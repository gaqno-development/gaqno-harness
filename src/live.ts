import type { ChildProcess } from "node:child_process";

/**
 * Sessão viva do Claude Code: o processo fica com o stdin aberto e
 * conversa em stream-json. É por aqui que a TUI responde pedidos de
 * permissão e fala com o agente enquanto ele trabalha.
 *
 * Regras: pedido sem resposta espera; mensagem de controle desconhecida
 * recebe erro, nunca allow; encerrar nega o que estiver pendente. O modo
 * de permissão é o que o usuário configurou: nada aqui o altera.
 *
 * Provado com o CLI 2.1.358: can_use_tool (allow e deny) e mensagem user
 * no meio do trabalho. NÃO verificado com o CLI real: a retirada de
 * pedido (control_cancel_request) e a resposta de controle com erro.
 */
export const LIVE_ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-prompt-tool", "stdio"];

type Input = Record<string, unknown>;

export type LiveEvent =
  | { kind: "permission"; id: string; toolName: string; input: Input; description?: string }
  | { kind: "unsupported"; id: string; reason: string }
  | { kind: "cancel"; id: string }
  | { kind: "result"; text: string }
  | { kind: "activity" }
  | { kind: "other" };

const isObject = (v: unknown): v is Input => typeof v === "object" && v !== null && !Array.isArray(v);

/** Uma linha do stdout do CLI vira um evento; o que não interessa à sessão vira "other". */
export function decodeLine(line: string): LiveEvent {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return { kind: "other" };
  }
  if (!isObject(msg)) return { kind: "other" };
  const id = typeof msg.request_id === "string" ? msg.request_id : undefined;
  if (msg.type === "control_request" && id) {
    const req = isObject(msg.request) ? msg.request : {};
    if (req.subtype !== "can_use_tool") return { kind: "unsupported", id, reason: `subtype não suportado: ${String(req.subtype)}` };
    if (typeof req.tool_name !== "string" || !req.tool_name || !isObject(req.input)) return { kind: "unsupported", id, reason: "pedido de permissão sem ferramenta ou sem input" };
    return { kind: "permission", id, toolName: req.tool_name, input: req.input, description: typeof req.description === "string" ? req.description : undefined };
  }
  if (msg.type === "control_cancel_request" && id) return { kind: "cancel", id };
  if (msg.type === "result") return { kind: "result", text: typeof msg.result === "string" ? msg.result : "" };
  if (msg.type === "assistant" || msg.type === "user" || msg.type === "stream_event" || (msg.type === "system" && msg.subtype === "init")) return { kind: "activity" };
  return { kind: "other" };
}

export type Decision = { behavior: "allow"; remember?: boolean } | { behavior: "deny"; message: string };

const line = (o: unknown) => JSON.stringify(o) + "\n";

export const encodeUser = (text: string) => line({ type: "user", message: { role: "user", content: text } });

export function encodeDecision(id: string, input: Input, decision: Decision): string {
  const response = decision.behavior === "allow" ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: decision.message };
  return line({ type: "control_response", response: { subtype: "success", request_id: id, response } });
}

export const encodeControlError = (id: string, error: string) => line({ type: "control_response", response: { subtype: "error", request_id: id, error } });

/** Ferramentas em que "permitir neste run" vale para qualquer arquivo. Nas demais, só para o pedido idêntico. */
const FILE_TOOLS = new Set(["Read", "Glob", "Grep", "Edit", "MultiEdit", "Write", "NotebookEdit"]);

const stable = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stable) : isObject(v) ? Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, stable(x)]) : v;

/** A regra do "permitir neste run": `id` compara, `label` é o que a pessoa lê antes de aceitar. */
export function ruleFor(toolName: string, input: Input): { id: string; label: string } {
  if (FILE_TOOLS.has(toolName)) return { id: toolName, label: `${toolName} em qualquer arquivo` };
  const { description: _, ...rest } = input; // a descrição é prosa do agente, não muda o que roda
  return { id: JSON.stringify([toolName, stable(toolName === "Bash" ? rest : input)]), label: toolName === "Bash" ? "só este mesmo comando exato" : "só este mesmo pedido, idêntico" };
}

export interface PendingPermission {
  /** Ordem de chegada entre todos os agentes. */
  seq: number;
  /** Única entre agentes: o request_id sozinho pode se repetir em dois processos. */
  key: string;
  requestId: string;
  runId: string;
  agent: string;
  epic?: string;
  task?: string;
  toolName: string;
  input: Input;
  description?: string;
}

export interface LiveContext {
  hub: LiveHub;
  runId: string;
  agent: string;
  epic?: string;
  task?: string;
}

interface Pipe {
  write(text: string): void;
  end(): void;
}

/** Uma execução viva: decide o que escrever no stdin do agente e quando fechá-lo. */
export class LiveSession {
  readonly requests = new Map<string, PendingPermission>();
  private pipe?: Pipe;
  private child?: ChildProcess;
  private buffer = "";
  private rules = new Set<string>();
  private results: string[] = [];
  private turnOpen = false;
  /** Houve mensagem além do prompt neste turno: ela pode virar um turno a mais depois do result. */
  private extraMessage = false;
  private ended = false;
  private closing = false;
  private drain?: NodeJS.Timeout;
  private kill9?: NodeJS.Timeout;

  constructor(
    readonly ctx: LiveContext,
    // 4s é o silêncio observado no probe depois do result sem nenhum turno novo.
    private readonly opts: { graceMs?: number } = {},
  ) {
    this.closing = ctx.hub.closed;
    ctx.hub.add(this);
  }

  connect(pipe: Pipe, prompt: string): void {
    this.pipe = pipe;
    this.turnOpen = true;
    pipe.write(encodeUser(prompt));
  }

  /** Liga a sessão a um processo recém-criado com stdin em pipe. */
  attach(child: ChildProcess, prompt: string): void {
    this.child = child;
    const stdin = child.stdin!;
    stdin.on("error", () => {}); // o processo morreu antes de ler: o close do filho é quem reporta
    this.connect({ write: (t) => void stdin.write(t), end: () => void stdin.end() }, prompt);
  }

  feed(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    for (const l of lines) if (l.trim()) this.handle(decodeLine(l));
  }

  private handle(event: LiveEvent): void {
    if (event.kind === "other") return;
    if (event.kind === "result") {
      if (event.text) this.results.push(event.text);
      this.turnOpen = false;
      this.settle();
      return;
    }
    if (event.kind === "cancel") {
      if (this.requests.delete(event.id)) this.ctx.hub.changed();
      this.settle();
      return;
    }
    if (event.kind === "unsupported") {
      this.write(encodeControlError(event.id, event.reason));
      return;
    }
    // Atividade ou pedido depois do result: começou outro turno.
    clearTimeout(this.drain);
    this.turnOpen = true;
    if (event.kind !== "permission" || this.requests.has(event.id)) return;
    if (this.closing) {
      this.write(encodeDecision(event.id, event.input, { behavior: "deny", message: "sessão encerrada" }));
    } else if (this.rules.has(ruleFor(event.toolName, event.input).id)) {
      this.write(encodeDecision(event.id, event.input, { behavior: "allow" }));
    } else {
      const { runId, agent, epic, task } = this.ctx;
      this.requests.set(event.id, { seq: this.ctx.hub.nextSeq(), key: `${runId}/${event.id}`, requestId: event.id, runId, agent, epic, task, toolName: event.toolName, input: event.input, description: event.description });
      this.ctx.hub.changed();
    }
  }

  respond(requestId: string, decision: Decision): boolean {
    const req = this.requests.get(requestId);
    if (!req || !this.write(encodeDecision(requestId, req.input, decision))) return false;
    this.requests.delete(requestId);
    if (decision.behavior === "allow" && decision.remember) {
      const rule = ruleFor(req.toolName, req.input).id;
      this.rules.add(rule);
      for (const other of [...this.requests.values()]) if (ruleFor(other.toolName, other.input).id === rule) this.respond(other.requestId, { behavior: "allow" });
    }
    this.settle();
    this.ctx.hub.changed();
    return true;
  }

  /** Mensagem do usuário durante o trabalho. `false` = a sessão já fechou e nada foi enviado. */
  send(text: string): boolean {
    if (this.closing || !this.write(encodeUser(text))) return false;
    clearTimeout(this.drain);
    this.turnOpen = true;
    this.extraMessage = true;
    return true;
  }

  /**
   * Fecha o stdin quando não há mais nada a esperar. Se a pessoa mandou
   * mensagem neste turno, o CLI pode tê-la lido depois do result: espera um
   * período de silêncio antes de fechar, e qualquer atividade reabre o turno.
   */
  private settle(): void {
    clearTimeout(this.drain);
    if (this.turnOpen || this.requests.size || this.ended || !this.pipe) return;
    if (this.extraMessage) this.drain = setTimeout(() => ((this.extraMessage = false), this.settle()), this.opts.graceMs ?? 4_000);
    else {
      this.ended = true;
      this.pipe.end();
    }
  }

  private write(text: string): boolean {
    if (!this.pipe || this.ended) return false;
    this.pipe.write(text);
    return true;
  }

  /** Nega o que está pendente e o que ainda chegar. Não mata: quem cancela o run faz isso. */
  close(reason = "o usuário encerrou a sessão"): void {
    this.closing = true;
    for (const id of [...this.requests.keys()]) this.respond(id, { behavior: "deny", message: reason });
  }

  /** Embrulha o kill do provider: nega antes de sinalizar e força se o processo não sair. */
  wrapKill<A extends unknown[]>(kill: (...args: A) => void): (...args: A) => void {
    return (...args) => {
      this.close();
      kill(...args);
      this.kill9 ??= setTimeout(() => this.child?.kill("SIGKILL"), this.ctx.hub.killAfterMs);
    };
  }

  /** Limite de trabalho que não conta o tempo em que o agente espera a pessoa. */
  limit(ms: number, onExpire: () => void): () => void {
    let worked = 0;
    const timer = setInterval(() => {
      if (!this.requests.size) worked += 1_000;
      if (worked >= ms) (clearInterval(timer), onExpire());
    }, 1_000);
    return () => clearInterval(timer);
  }

  /** O processo saiu (ou nem nasceu): some da tela e solta os timers. */
  dispose(): void {
    clearTimeout(this.drain);
    clearTimeout(this.kill9);
    this.ended = true;
    this.requests.clear();
    this.ctx.hub.remove(this);
  }

  /** O texto de todos os turnos, na ordem. */
  resultText(): string {
    return this.results.join("\n\n");
  }
}

/** As sessões vivas deste processo. A TUI lê a fila daqui e responde por aqui. */
export class LiveHub {
  closed = false;
  readonly killAfterMs: number;
  private seq = 0;
  private live = new Map<string, LiveSession>();
  private listeners = new Set<() => void>();

  constructor(opts: { killAfterMs?: number } = {}) {
    this.killAfterMs = opts.killAfterMs ?? 5_000;
  }

  add(session: LiveSession): void {
    this.live.set(session.ctx.runId, session);
    this.changed();
  }

  remove(session: LiveSession): void {
    this.live.delete(session.ctx.runId);
    this.changed();
  }

  nextSeq(): number {
    return ++this.seq;
  }

  sessions(): LiveContext[] {
    return [...this.live.values()].map((s) => s.ctx);
  }

  pending(): PendingPermission[] {
    return [...this.live.values()].flatMap((s) => [...s.requests.values()]).sort((a, b) => a.seq - b.seq);
  }

  respond(key: string, decision: Decision): boolean {
    const req = this.pending().find((p) => p.key === key);
    return req ? this.live.get(req.runId)!.respond(req.requestId, decision) : false;
  }

  /** Fala com o agente deste run enquanto ele trabalha. `false` = não entregue. */
  send(runId: string, text: string): boolean {
    return this.live.get(runId)?.send(text) ?? false;
  }

  /** Fim da TUI: nega tudo e não aceita mais nada. */
  close(): void {
    this.closed = true;
    for (const s of this.live.values()) s.close();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  changed(): void {
    for (const l of this.listeners) l();
  }
}
