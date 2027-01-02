import { resolve as resolvePath } from "node:path";
import { excerpt, type MaestroAction } from "./maestro.js";
import { runOutcome, type RunRecord } from "./types.js";

/** Quantos agentes trabalham ao mesmo tempo; o resto espera vaga. */
export const DEFAULT_MAX_AGENTS = 4;

export interface Job {
  id: string;
  action: MaestroAction;
  /** Muda arquivos. Quem só lê pode dividir a pasta com outros que só leem. */
  writes: boolean;
  /** A pasta declarada para o trabalho; sem ela, só quem escreve disputa a pasta padrão. */
  dir?: string;
  /** Conversa interrompida que este trabalho retoma, em vez de começar outra. */
  resume?: string;
  state: "waiting" | "running" | "done" | "failed" | "dropped";
  record?: RunRecord;
}

/** O que aconteceu quando um agente acabou: quem deixou de rodar por causa dele e se o plano segue sozinho. */
export interface Settled {
  job: Job;
  record?: RunRecord;
  /** Não chegou a começar. */
  error?: string;
  dropped: Job[];
  /** Há etapa do mesmo plano começando ou esperando: o Maestro não precisa decidir nada agora. */
  continues: boolean;
}

export interface SchedulerDeps {
  max: number;
  cwd: string;
  run: (job: Job, context: string, onStart: () => void) => Promise<RunRecord | undefined>;
  onSettled?: (event: Settled) => void;
  /** Quanto o épico importa: maior entra antes. Quem já trabalha não é interrompido. */
  priority?: (epic: string | undefined) => number;
  /** Motivo para não começar mais ninguém agora (máquina sobrecarregada). Nunca segura o único agente. */
  hold?: () => string | undefined;
  /** Aviso que vale para todo agente que começa agora. */
  note?: () => string;
  /** A fila mudou. */
  onChange?: () => void;
  /** Motivo para quem espera não começar mais (o provider do agente saiu do ar); undefined é que ainda pode. */
  gone?: (job: Job) => Promise<string | undefined>;
}

const BLOCKED = /^\W*BLOQUEADO\b/m;
/** Cada épico tem os próprios nomes: "api" de um não é "api" do outro. */
const scope = (job: Job) => job.action.epic ?? "";
const nameOf = (job: Job) => `${job.action.agent} (${job.id})`;

/**
 * Distribui os agentes de um plano: independentes andam juntos, quem tem
 * `depois` espera, e dois agentes nunca mexem na mesma pasta ao mesmo
 * tempo. Falha, cancelamento ou "BLOQUEADO" param só quem dependia dele.
 */
export class Scheduler {
  private readonly jobs: Job[] = [];
  private readonly births = new Map<Job, Promise<void>>();
  private readonly ends = new Map<Job, Promise<void>>();
  private count = 0;
  private closed = false;

  constructor(private readonly deps: SchedulerDeps) {}

  /** Aceita os despachos de uma resposta. Cada um resolve quando nasce (undefined) ou com o motivo da espera; recusa lança. */
  add(actions: { action: MaestroAction; writes: boolean; dir?: string; resume?: string }[]): Promise<string | undefined>[] {
    const batch = actions.map(({ action, writes, dir, resume }): Job => ({ id: action.id ?? `t${++this.count}`, action, writes, dir: dir && resolvePath(dir), resume, state: "waiting" }));
    const refused = new Map<Job, string>();
    batch.forEach((job, i) => {
      if (batch.findIndex((j) => j.id === job.id) !== i || this.jobs.some((j) => j.id === job.id && scope(j) === scope(job) && (j.state === "waiting" || j.state === "running"))) refused.set(job, `o id "${job.id}" já está em uso`);
    });
    // Dependência que não existe, foi recusada ou fecha um ciclo nunca se resolveria: recusa em vez de esperar para sempre.
    const settled = new Set(this.jobs.filter((j) => batch.some((b) => scope(b) === scope(j))).map((j) => j.id));
    for (let changed = true; changed; ) {
      changed = false;
      for (const job of batch) {
        if (refused.has(job) || settled.has(job.id) || !(job.action.after ?? []).every((id) => settled.has(id))) continue;
        settled.add(job.id);
        changed = true;
      }
    }
    for (const job of batch) if (!refused.has(job) && !settled.has(job.id)) refused.set(job, `depende de "${job.action.after!.filter((id) => !settled.has(id)).join(", ")}", que não existe, foi recusado ou depende dele`);
    this.jobs.push(...batch.filter((j) => !refused.has(j)));
    this.pump();
    return batch.map(async (job) => {
      if (refused.has(job)) throw new Error(refused.get(job));
      if (job.state === "dropped") throw new Error(`${this.blockers(job).map(nameOf).join(", ")} não entregou`);
      await this.births.get(job);
      return job.state === "waiting" ? this.why(job) : undefined;
    });
  }

  /** O harness está saindo: a vaga de quem é encerrado agora não chama o próximo. */
  close(): void {
    this.closed = true;
  }

  /** Quem ainda não começou, e o que falta. */
  waiting(): { id: string; agent: string; epic?: string; card?: string; task: string; why: string; resume?: string }[] {
    return this.jobs.filter((j) => j.state === "waiting").map((j) => ({ id: j.id, agent: j.action.agent, epic: j.action.epic, card: j.action.card, task: j.action.task, why: this.why(j), resume: j.resume }));
  }

  /** Há gente deste épico trabalhando ou esperando. */
  active(epic: string): boolean {
    return this.jobs.some((j) => j.action.epic === epic && (j.state === "running" || j.state === "waiting"));
  }

  /** Resolve quando não sobra ninguém trabalhando nem esperando (uso fora da TUI). */
  async idle(): Promise<void> {
    for (let running = this.running(); running.length; running = this.running()) await Promise.all(running.map((j) => this.ends.get(j)));
  }

  private running = () => this.jobs.filter((j) => j.state === "running");
  private byId = (id: string, of: Job) => this.jobs.filter((j) => j.id === id && scope(j) === scope(of)).at(-1);
  private parents = (job: Job) => (job.action.after ?? []).map((id) => this.byId(id, job)).filter((j): j is Job => Boolean(j));
  private children = (job: Job) => this.jobs.filter((j) => this.parents(j).includes(job));
  private blockers = (job: Job) => this.parents(job).filter((p) => p.state === "failed" || p.state === "dropped");

  /** Quem está usando a pasta de um jeito que não combina com este trabalho. */
  private rival(job: Job): Job | undefined {
    const place = (j: Job) => j.dir ?? resolvePath(this.deps.cwd);
    return this.running().find((j) => place(j) === place(job) && ((j.writes && job.writes) || (Boolean(j.dir && job.dir) && (j.writes || job.writes))));
  }

  private why(job: Job): string {
    const missing = this.parents(job).filter((p) => p.state !== "done");
    if (missing.length) return `espera ${missing.map(nameOf).join(", ")}`;
    const rival = this.rival(job);
    if (rival) return `espera ${nameOf(rival)} liberar a pasta ${job.dir ?? this.deps.cwd}`;
    const held = this.running().length < this.deps.max ? this.held() : undefined;
    return held ? `espera a máquina aliviar: ${held}` : `espera vaga: ${this.deps.max} agentes já trabalham`;
  }

  private held = () => (this.running().length ? this.deps.hold?.() : undefined);

  /** Tenta de novo quem espera: a máquina aliviou ou a prioridade mudou. */
  poke(): void {
    if (this.jobs.some((j) => j.state === "waiting")) this.pump();
  }

  /** Quem espera um agente que não pode mais trabalhar sai da fila como falha, com o motivo; quem dependia dele não começa. */
  async sweep(): Promise<void> {
    const gone = this.deps.gone;
    if (!gone) return;
    await Promise.all(
      this.jobs.filter((j) => j.state === "waiting").map(async (job) => {
        const reason = await gone(job).catch(() => undefined);
        if (reason && job.state === "waiting") this.settle(job, undefined, reason);
      }),
    );
  }

  private pump(): void {
    if (this.closed) return;
    const rank = (job: Job) => this.deps.priority?.(job.action.epic) ?? 0;
    const queue = this.jobs.filter((j) => j.state === "waiting").sort((a, b) => rank(b) - rank(a)); // empate: ordem de chegada
    for (let changed = true; changed; ) {
      changed = false;
      for (const job of queue) {
        if (job.state !== "waiting") continue;
        if (this.blockers(job).length) {
          job.state = "dropped";
          changed = true;
        } else if (this.parents(job).every((p) => p.state === "done") && this.running().length < this.deps.max && !this.rival(job) && !this.held()) {
          this.launch(job);
          changed = true;
        }
      }
    }
    this.deps.onChange?.();
  }

  private launch(job: Job): void {
    job.state = "running";
    let born!: () => void;
    let failed!: (err: Error) => void;
    const birth = new Promise<void>((ok, no) => ((born = ok), (failed = no)));
    birth.catch(() => {}); // quem nasceu depois da resposta não tem ninguém esperando; o motivo sai no onSettled
    this.births.set(job, birth);
    const end = this.deps.run(job, this.contextFor(job), born).then(
      (record) => (born(), this.settle(job, record)),
      (err: Error) => (failed(err), this.settle(job, undefined, err.message)),
    );
    this.ends.set(job, end);
  }

  private settle(job: Job, record?: RunRecord, error?: string): void {
    job.record = record;
    const before = new Set(this.jobs.filter((j) => j.state === "dropped"));
    job.state = !error && record && runOutcome(record) === "ok" && !BLOCKED.test(record.output) ? "done" : "failed";
    this.pump();
    const dropped = this.jobs.filter((j) => j.state === "dropped" && !before.has(j));
    this.deps.onSettled?.({ job, record, error, dropped, continues: this.children(job).some((j) => j.state === "waiting" || j.state === "running") });
  }

  /** O que o agente precisa saber além da tarefa: o que veio antes, quem trabalha junto e como parar a fila. */
  private contextFor(job: Job): string {
    const parts: string[] = [];
    const note = this.deps.note?.().trim();
    if (note) parts.push(note);
    const before = this.parents(job).filter((p) => p.record);
    if (before.length) parts.push(`RESULTADO DE QUEM VEIO ANTES:\n${before.map((p) => `--- ${nameOf(p)}\n${excerpt(p.record!.output, 4_000)}`).join("\n")}`);
    const same = this.running().filter((j) => j !== job && (j.action.card ?? j.action.epic) !== undefined && (j.action.card ?? j.action.epic) === (job.action.card ?? job.action.epic));
    if (same.length) parts.push(`TRABALHAM AO MESMO TEMPO NESTE CARD (não mexa na parte deles):\n${same.map((j) => `- ${nameOf(j)}${j.dir ? ` em ${j.dir}` : ""}: ${j.action.task.slice(0, 300)}`).join("\n")}`);
    if (this.children(job).length) parts.push(`Outros agentes começam sozinhos quando você terminar. Se eles NÃO devem começar (parecer com mudanças, impedimento, entrega incompleta), escreva uma linha começando com "BLOQUEADO:" e o motivo.`);
    return parts.join("\n\n");
  }
}
