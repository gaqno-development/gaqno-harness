import { maskSecrets } from "./secrets.js";
import { appendFileSync, chmodSync, closeSync, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { dirname } from "node:path";

/**
 * A transcrição de um run: eventos próprios do harness (iguais para
 * qualquer provider), extraídos do stream linha a linha e gravados em
 * JSONL append-only ao lado do record. O record continua sendo o
 * resumo; a transcrição é o que a view de sessão desenha.
 *
 * `scope` é o id do subagente dono do evento; ausente = o run principal.
 */
export type TranscriptEvent = { scope?: string; ts?: string } & (
  | { t: "user" | "text" | "thinking" | "note"; text: string }
  | { t: "tool"; id: string; name: string; summary: string }
  | { t: "result"; id: string; text: string; lines: number; error?: boolean }
  | { t: "subagent"; id: string; name?: string; task?: string; status?: SubagentStatus; tokens?: number; ms?: number }
  | { t: "task"; id: string; title?: string; status?: TaskStatus }
  | { t: "end"; ok: boolean; cancelled?: boolean; error?: string; ms?: number; tokens?: number; costUsd?: number }
);
export type TaskStatus = "pending" | "in_progress" | "completed" | "deleted";
export type SubagentStatus = "running" | "done" | "failed";

/** Tetos do que vai pro disco: saída de ferramenta é livre e pode ter megabytes. */
export const MAX_RESULT_CHARS = 2_000;
const MAX_TEXT_CHARS = 20_000;
const MAX_FILE_BYTES = 8_000_000;

/** O que o provider precisa do stream ao terminar (e a cada linha, para o progresso ao vivo). */
export interface StreamSnapshot {
  text: string;
  thinking?: string;
  activity?: string;
  costUsd?: number;
  tokensUsed?: number;
  sessionId?: string;
  limits?: import("./types.js").PlanLimits;
  /** Alguma linha era do protocolo; sem isso o stdout cru é a resposta. */
  sawJson: boolean;
}

/** O uso do plano que o Claude Code informa no `rate_limit_event`; janela sem percentual ou sem hora de zerar fica de fora. */
function planLimits(event: Json): StreamSnapshot["limits"] {
  const all = isObject(event.rate_limit_info) && isObject(event.rate_limit_info.unifiedWindows) ? event.rate_limit_info.unifiedWindows : {};
  const windows = (["five_hour", "seven_day"] as const).flatMap((id) => {
    const w = all[id];
    const used = isObject(w) ? num(w.utilization) : undefined;
    const resetsAt = isObject(w) ? num(w.resetsAt) : undefined;
    return used === undefined || !resetsAt ? [] : [{ id, used, resetsAt: resetsAt * 1000 }];
  });
  return windows.length ? { at: Date.now(), windows } : undefined;
}

/** Parser incremental: cada linha entra uma vez e o acumulado mora aqui dentro. */
export interface StreamParser {
  push(line: string): TranscriptEvent[];
  snapshot(): StreamSnapshot;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

function parseLine(line: string): Json | undefined {
  if (!line.trim()) return undefined;
  try {
    const value: unknown = JSON.parse(line);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined; // linha não-JSON no stream: ignora
  }
}

/** Descreve a ferramenta em uso numa frase curta: "Bash: git status", "Read: src/app.ts". */
export function describeTool(name: string, input?: Json, max = 60): string {
  const detail = ["command", "file_path", "pattern", "path", "description", "query", "url", "skill"].map((k) => str(input?.[k])).find(Boolean);
  return detail ? `${name}: ${detail.slice(0, max)}` : name;
}

function resultEvent(id: string, raw: string, error: boolean, scope?: string): TranscriptEvent {
  const text = raw.trimEnd();
  return { ...(scope ? { scope } : {}), t: "result", id, text: text.slice(0, MAX_RESULT_CHARS), lines: text ? text.split("\n").length : 0, ...(error ? { error: true } : {}) };
}

/** O texto de um tool_result: string direta ou lista de blocos (imagem vira um marcador). */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(isObject).map((b) => str(b.text) ?? (b.type === "text" ? "" : `[${String(b.type)}]`)).join("\n");
}

/** A lista de tarefas do agente: vira a lista da tela, não linha de ferramenta na conversa. */
export const TASK_TOOLS = ["TaskCreate", "TaskUpdate", "TaskList", "TaskGet"];
const TASK_STATUS = new Set<unknown>(["pending", "in_progress", "completed", "deleted"]);

const AGENT_TOOLS = new Set(["Agent", "Task"]);

/** stream-json do Claude Code. Evento com parent_tool_use_id é do subagente criado por aquele tool_use. */
export function claudeParser(): StreamParser {
  const snap: StreamSnapshot = { text: "", sawJson: false };
  const agents = new Map<string, { background: boolean; closed: boolean }>();
  const taskCalls = new Map<string, { name: string; input: Json }>();

  /** O número da tarefa só existe na resposta do CLI; por isso o evento nasce no resultado, e só quando deu certo. */
  const taskEvent = (call: { name: string; input: Json }, event: Json, block: Json): TranscriptEvent[] => {
    if (block.is_error === true) return [];
    const reply = isObject(event.tool_use_result) ? event.tool_use_result : {};
    if (call.name === "TaskCreate") {
      const id = (isObject(reply.task) && str(reply.task.id)) || /Task #(\d+)/.exec(contentText(block.content))?.[1];
      return id ? [{ t: "task", id, title: (str(call.input.subject) ?? "").slice(0, 300), status: "pending" }] : [];
    }
    const id = str(call.input.taskId);
    if (call.name !== "TaskUpdate" || !id || reply.success === false) return [];
    const status = TASK_STATUS.has(call.input.status) ? (call.input.status as TaskStatus) : undefined;
    const title = str(call.input.subject)?.slice(0, 300);
    return [{ t: "task", id, ...(title ? { title } : {}), ...(status ? { status } : {}) }];
  };

  const pushMessage = (event: Json, scope: string | undefined): TranscriptEvent[] => {
    const out: TranscriptEvent[] = [];
    const own = scope ? { scope } : {};
    if (scope && !agents.has(scope)) {
      // Subagente cuja criação não apareceu no stream: nasce aqui.
      agents.set(scope, { background: false, closed: false });
      out.push({ t: "subagent", id: scope, name: str(event.subagent_type), task: str(event.task_description), status: "running" });
    }
    const content = isObject(event.message) && Array.isArray(event.message.content) ? event.message.content.filter(isObject) : [];
    for (const block of content) {
      const text = str(block.text);
      const thinking = str(block.thinking);
      const id = str(block.id);
      const name = str(block.name);
      if (event.type === "user") {
        const target = str(block.tool_use_id);
        const call = target ? taskCalls.get(target) : undefined;
        if (call) {
          out.push(...taskEvent(call, event, block).map((e) => ({ ...own, ...e })));
          continue;
        }
        if (block.type === "tool_result" && target) {
          out.push(resultEvent(target, contentText(block.content), block.is_error === true, scope));
          const agent = agents.get(target);
          if (agent && !agent.background && !agent.closed) {
            agent.closed = true;
            out.push({ t: "subagent", id: target, status: block.is_error === true ? "failed" : "done" });
          }
        } else if (block.type === "text" && text && scope) {
          out.push({ ...own, t: "user", text: text.slice(0, MAX_TEXT_CHARS) });
        }
      } else if (block.type === "thinking" && thinking) {
        if (!scope) snap.thinking = snap.thinking ? `${snap.thinking}\n${thinking}` : thinking;
        out.push({ ...own, t: "thinking", text: thinking.slice(0, MAX_TEXT_CHARS) });
      } else if (block.type === "text" && text) {
        if (!scope) snap.text += text;
        out.push({ ...own, t: "text", text: text.slice(0, MAX_TEXT_CHARS) });
      } else if (block.type === "tool_use" && name) {
        const input = isObject(block.input) ? block.input : undefined;
        if (id && TASK_TOOLS.includes(name)) {
          taskCalls.set(id, { name, input: input ?? {} });
          continue;
        }
        if (!scope) snap.activity = describeTool(name, input);
        out.push({ ...own, t: "tool", id: id ?? "", name, summary: describeTool(name, input, 200) });
        if (id && AGENT_TOOLS.has(name)) {
          agents.set(id, { background: input?.run_in_background === true, closed: false });
          out.push({ ...own, t: "subagent", id, name: str(input?.subagent_type), task: str(input?.description), status: "running" });
        }
      }
    }
    return out;
  };

  const pushTask = (event: Json): TranscriptEvent[] => {
    const id = str(event.tool_use_id);
    if (!id) return [];
    // task_* também existe para comando em segundo plano: só interessa agente.
    if (!agents.has(id)) {
      if (event.subtype !== "task_started" || event.task_type !== "local_agent") return [];
      agents.set(id, { background: false, closed: false });
    }
    const agent = agents.get(id)!;
    const usage = isObject(event.usage) ? { tokens: num(event.usage.total_tokens), ms: num(event.usage.duration_ms) } : {};
    if (event.subtype === "task_started") {
      if (event.is_backgrounded === true) agent.background = true;
      return [{ t: "subagent", id, name: str(event.subagent_type), task: str(event.description), status: "running" }];
    }
    if (event.subtype === "task_progress") return [{ t: "subagent", id, ...usage }];
    if (event.subtype === "task_notification") {
      agent.closed = true;
      return [{ t: "subagent", id, status: event.status === "completed" ? "done" : "failed", ...usage }];
    }
    return [];
  };

  return {
    push(line) {
      const event = parseLine(line);
      if (!event) return [];
      if (typeof event.type === "string") snap.sawJson = true;
      snap.sessionId = str(event.session_id) ?? snap.sessionId;
      if (event.type === "assistant" || event.type === "user") return pushMessage(event, str(event.parent_tool_use_id));
      if (event.type === "system") return pushTask(event);
      if (event.type === "rate_limit_event") snap.limits = planLimits(event) ?? snap.limits;
      if (event.type === "result") {
        // Erro sem texto: o motivo vira a saída, para o run nunca fechar mudo.
        const errors = Array.isArray(event.errors) ? event.errors.filter((e) => typeof e === "string").join("\n") : "";
        snap.text = str(event.result) ?? (event.is_error === true && !snap.text ? errors || (str(event.subtype) ?? "") : snap.text);
        snap.costUsd = num(event.total_cost_usd) ?? snap.costUsd;
        if (isObject(event.usage)) snap.tokensUsed = (num(event.usage.input_tokens) ?? 0) + (num(event.usage.output_tokens) ?? 0);
      }
      return [];
    },
    snapshot: () => ({ ...snap }),
  };
}

/** --json do Codex: reasoning vira thinking, agent_message vira texto e command_execution vira Bash. */
export function codexParser(): StreamParser {
  const snap: StreamSnapshot = { text: "", sawJson: false };
  const seen = new Set<string>();
  return {
    push(line) {
      const event = parseLine(line);
      if (event?.type === "thread.started") snap.sessionId = str(event.thread_id) ?? snap.sessionId;
      const item = event && isObject(event.item) ? event.item : undefined;
      if (!event || !item) return [];
      const text = str(item.text);
      if (item.type === "reasoning" && text) {
        snap.sawJson = true;
        snap.thinking = snap.thinking ? `${snap.thinking}\n${text}` : text;
        return [{ t: "thinking", text: text.slice(0, MAX_TEXT_CHARS) }];
      }
      if (item.type === "agent_message" && text) {
        snap.sawJson = true;
        snap.text = text;
        return [{ t: "text", text: text.slice(0, MAX_TEXT_CHARS) }];
      }
      if (item.type !== "command_execution") return [];
      snap.sawJson = true;
      const input = { command: str(item.command) ?? "" };
      snap.activity = `Bash: ${input.command.slice(0, 60)}`;
      const id = str(item.id) ?? "";
      const out: TranscriptEvent[] = [];
      if (!id || !seen.has(id)) out.push({ t: "tool", id, name: "Bash", summary: describeTool("Bash", input, 200) });
      if (id) seen.add(id);
      if (event.type === "item.completed") out.push(resultEvent(id, str(item.aggregated_output) ?? "", typeof item.exit_code === "number" && item.exit_code !== 0));
      return out;
    },
    snapshot: () => ({ ...snap }),
  };
}

/** Os nomes de ferramenta do OpenCode, como a tela já mostra os dos outros. */
const OPENCODE_TOOLS: Record<string, string> = { shell: "Bash", bash: "Bash", read: "Read", write: "Write", edit: "Edit", patch: "Edit", glob: "Glob", grep: "Grep", webfetch: "WebFetch", websearch: "WebSearch" };

/** --format json do OpenCode: uma linha por parte pronta; custo e tokens vêm somados passo a passo. */
export function opencodeParser(): StreamParser {
  const snap: StreamSnapshot = { text: "", sawJson: false };
  let message: string | undefined;
  return {
    push(line) {
      const event = parseLine(line);
      if (!event || typeof event.type !== "string") return [];
      snap.sawJson = true;
      snap.sessionId = str(event.sessionID) ?? snap.sessionId;
      if (event.type === "error") {
        const error = isObject(event.error) ? event.error : {};
        snap.text = [snap.text, [str(error.type) ?? str(error.name), str(error.message) ?? (isObject(error.data) ? str(error.data.message) : undefined)].filter(Boolean).join(": ") || "erro sem descrição"].filter(Boolean).join("\n");
        return [];
      }
      const part = isObject(event.part) ? event.part : {};
      const text = str(part.text);
      if (event.type === "reasoning" && text) {
        snap.thinking = snap.thinking ? `${snap.thinking}\n${text}` : text;
        return [{ t: "thinking", text: text.slice(0, MAX_TEXT_CHARS) }];
      }
      if (event.type === "text" && text) {
        // A resposta é a última mensagem; as de antes são narração entre ferramentas.
        const same = message !== undefined && message === str(part.messageID);
        message = str(part.messageID);
        snap.text = same ? snap.text + text : text;
        return [{ t: "text", text: text.slice(0, MAX_TEXT_CHARS) }];
      }
      if (event.type === "step_finish") {
        const tokens = isObject(part.tokens) ? part.tokens : {};
        snap.tokensUsed = (snap.tokensUsed ?? 0) + (num(tokens.input) ?? 0) + (num(tokens.output) ?? 0) + (num(tokens.reasoning) ?? 0);
        snap.costUsd = (snap.costUsd ?? 0) + (num(part.cost) ?? 0);
        return [];
      }
      const tool = str(part.tool);
      if (event.type !== "tool_use" || !tool) return [];
      const state = isObject(part.state) ? part.state : {};
      const input = isObject(state.input) ? state.input : {};
      const meta = isObject(state.metadata) && isObject(state.metadata.metadata) ? state.metadata.metadata : {};
      // As ferramentas de MCP chegam dentro de um script (`execute`): vale o nome do que ele chamou.
      const called = Array.isArray(meta.toolCalls) ? meta.toolCalls.filter(isObject).map((c) => str(c.tool)).filter(Boolean).join(", ") : "";
      const name = OPENCODE_TOOLS[tool] ?? tool;
      const shown = called ? { description: called } : input;
      snap.activity = describeTool(name, shown);
      const id = str(part.id) ?? "";
      return [{ t: "tool", id, name, summary: describeTool(name, shown, 200) }, resultEvent(id, str(state.output) ?? str(state.error) ?? "", state.status === "error" || meta.error === true || (num(meta.exit) ?? 0) !== 0)];
    },
    snapshot: () => ({ ...snap }),
  };
}

const ANTIGRAVITY_TOOLS: Record<string, string> = { run_command: "Bash", write_to_file: "Write" };

/** --output-format stream-json do Antigravity: passos numerados, com o texto em pedaços, e um resultado no fim. */
export function antigravityParser(): StreamParser {
  const snap: StreamSnapshot = { text: "", sawJson: false };
  const seen = new Set<string>();
  let step: string | undefined;
  return {
    push(line) {
      const event = parseLine(line);
      if (!event || typeof event.event !== "string") return [];
      snap.sawJson = true;
      const body = isObject(event[event.event]) ? (event[event.event] as Json) : {};
      snap.sessionId = str(body.conversation_id) ?? str(event.conversation_id) ?? snap.sessionId;
      if (event.event === "result") {
        const usage = isObject(body.usage) ? body.usage : {};
        snap.tokensUsed = num(usage.total_tokens) ?? snap.tokensUsed;
        snap.text = [str(body.response)?.trim() ?? snap.text, str(body.error)].filter(Boolean).join("\n");
        return [];
      }
      if (event.event !== "step_update") return [];
      const index = String(body.step_index);
      const delta = str(body.text_delta);
      if (body.step_type === "agent_response" && delta) {
        snap.text = step === index ? snap.text + delta : delta;
        step = index;
      }
      if (body.step_type === "agent_response") return body.state === "DONE" && step === index && snap.text.trim() ? [{ t: "text", text: snap.text.trim().slice(0, MAX_TEXT_CHARS) }] : [];
      if (body.step_type !== "tool") return [];
      const info = isObject(body.tool_info) ? body.tool_info : {};
      const raw = str(body.tool_name) ?? str(info.name) ?? "ferramenta";
      const name = ANTIGRAVITY_TOOLS[raw] ?? raw;
      const params = isObject(info.parameters) ? info.parameters : {};
      const input = { command: str(params.CommandLine) ?? Object.values(params).find((v) => typeof v === "string" && v) };
      snap.activity = describeTool(name, input);
      const out: TranscriptEvent[] = [];
      if (!seen.has(index)) out.push({ t: "tool", id: index, name, summary: describeTool(name, input, 200) });
      seen.add(index);
      const error = isObject(info.error) ? (str(info.error.message) ?? "falhou") : undefined;
      if (body.state === "DONE") out.push(resultEvent(index, error ?? str(info.output) ?? "", error !== undefined));
      return out;
    },
    snapshot: () => ({ ...snap }),
  };
}

/** Passa um stdout inteiro pelo parser (o fim do run e os testes). */
export function parseAll(parser: StreamParser, stdout: string): StreamSnapshot {
  for (const line of stdout.split("\n")) parser.push(line);
  return parser.snapshot();
}

/**
 * Liga os pedaços do stdout ao parser: cada linha completa é lida uma
 * única vez, vira eventos e progresso. `end` fecha a última linha, que
 * pode chegar sem quebra.
 */
export function streamFeed(
  input: { onProgress?: (partial: StreamSnapshot) => void | Promise<void>; onEvents?: (events: TranscriptEvent[]) => void },
  parser: StreamParser,
): { chunk: (chunk: string) => void; end: () => StreamSnapshot } {
  let buffer = "";
  const push = (line: string) => {
    if (!line.trim()) return;
    const events = parser.push(line);
    if (events.length) input.onEvents?.(events);
    void input.onProgress?.(parser.snapshot());
  };
  return {
    chunk(chunk) {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop() ?? "";
      lines.forEach(push);
    },
    end() {
      push(buffer);
      buffer = "";
      return parser.snapshot();
    },
  };
}

export interface TranscriptLog {
  write(events: TranscriptEvent[]): void;
}

/**
 * Abre a transcrição para gravação. 0600: a saída de ferramenta pode
 * trazer segredo do projeto e o arquivo não precisa ser lido por mais
 * ninguém. Falha de disco nunca derruba o run.
 */
export function openTranscript(path: string, maxBytes = MAX_FILE_BYTES): TranscriptLog {
  let bytes = 0;
  let ready = false;
  return {
    write(events) {
      if (!events.length || bytes > maxBytes) return;
      try {
        if (!ready) mkdirSync(dirname(path), { recursive: true });
        const ts = new Date().toISOString();
        let data = maskSecrets(events.map((e) => JSON.stringify({ ts, ...e }) + "\n").join(""));
        bytes += Buffer.byteLength(data);
        if (bytes > maxBytes) data += JSON.stringify({ ts, t: "note", text: "transcrição cortada: o arquivo chegou no teto de tamanho" }) + "\n";
        appendFileSync(path, data, { mode: 0o600 });
        if (!ready) chmodSync(path, 0o600);
        ready = true;
      } catch {
        // sem transcrição, o record continua valendo
      }
    },
  };
}

/** Leitor incremental: cada `read` lê só o que cresceu e devolve a mesma lista, com os eventos novos no fim. */
export class TranscriptReader {
  private offset = 0;
  private readonly events: TranscriptEvent[] = [];
  constructor(private readonly path: string) {}

  read(): TranscriptEvent[] {
    let fd: number;
    try {
      fd = openSync(this.path, "r");
    } catch {
      return this.events; // ainda não existe (ou run anterior à transcrição)
    }
    try {
      const size = fstatSync(fd).size;
      if (size <= this.offset) return this.events;
      const chunk = Buffer.alloc(size - this.offset);
      const got = readSync(fd, chunk, 0, chunk.length, this.offset);
      // Só até a última quebra: o resto é linha (ou caractere) pela metade.
      const end = chunk.subarray(0, got).lastIndexOf(0x0a) + 1;
      this.offset += end;
      for (const line of chunk.toString("utf8", 0, end).split("\n")) {
        const event = parseLine(line);
        if (event && typeof event.t === "string") this.events.push(event as unknown as TranscriptEvent);
      }
    } catch {
      // leitura falhou agora: tenta de novo no próximo tick
    } finally {
      closeSync(fd);
    }
    return this.events;
  }
}
