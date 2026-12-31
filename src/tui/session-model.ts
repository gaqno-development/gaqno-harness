import { PROVIDERS } from "../providers.js";
import type { SubagentStatus, TaskStatus, TranscriptEvent } from "../transcript.js";
import type { RunRecord } from "../types.js";
import type { TuiData } from "./state.js";

/**
 * O que a view de sessão enxerga: `main` (o Maestro), as conversas dos
 * agentes e os subagentes que cada run criou. Uma conversa é a cadeia
 * de runs ligados por `continues`; o id dela é o do primeiro run.
 */
export type ItemStatus = "idle" | SubagentStatus | "cancelled";

export interface SessionItem {
  id: string;
  kind: "main" | "run" | "subagent";
  depth: number;
  name: string;
  task: string;
  status: ItemStatus;
  ms?: number;
  tokens?: number;
  /** Id da conversa dona da transcrição ("main" ou o primeiro run). */
  owner: string;
  /** Só em subagente: o id dele dentro da transcrição. */
  scope?: string;
  /** Subagentes recolhidos: o run terminou e não está aberto. */
  hiddenSubagents?: number;
  /** O run mais recente da conversa. */
  last?: RunRecord;
  /** Por que esta sessão não recebe mensagem agora; ausente = recebe. */
  blocked?: string;
  /** O run em execução que recebe a mensagem na hora, pelo canal vivo. */
  live?: string;
}

export interface Chain {
  id: string;
  runs: RunRecord[];
}

const RECENT = 8;
const SEP = "::";

export const isRunning = (r: RunRecord): boolean => r.status === "running" && !r.orphan;

function runStatus(r: RunRecord): ItemStatus {
  if (isRunning(r)) return "running";
  if (r.orphan || r.cancelled || (r.status as string) === "cancelled") return "cancelled";
  return r.exitCode === 0 ? "done" : "failed";
}

/** Data ISO já ordena como texto; o localeCompare custa muito mais e roda duas vezes por segundo. */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Agrupa os runs em conversas, cada uma na ordem em que aconteceu. */
export function buildChains(records: RunRecord[]): Chain[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const rootOf = (r: RunRecord): string => {
    const seen = new Set<string>();
    let current = r;
    while (current.continues && byId.has(current.continues) && !seen.has(current.id)) {
      seen.add(current.id);
      current = byId.get(current.continues)!;
    }
    return current.id;
  };
  const chains = new Map<string, Chain>();
  for (const r of [...records].sort((a, b) => byText(a.startedAt, b.startedAt))) {
    const id = rootOf(r);
    const chain = chains.get(id) ?? { id, runs: [] };
    chain.runs.push(r);
    chains.set(id, chain);
  }
  return [...chains.values()];
}

/** As conversas que cabem na lista: quem roda, os recentes e a que está aberta. */
export function visibleChains(records: RunRecord[], open: string): Chain[] {
  const last = (c: Chain) => c.runs[c.runs.length - 1];
  const sorted = buildChains(records).sort((a, b) => byText(last(b).startedAt, last(a).startedAt));
  const running = sorted.filter((c) => isRunning(last(c)));
  const finished = sorted.filter((c) => !isRunning(last(c)));
  return [...running, ...finished.filter((c, i) => i < RECENT || c.id === open.split(SEP)[0])];
}

/** Por que a conversa não aceita mensagem agora. */
export function blockedReason(last: RunRecord): string | undefined {
  if (isRunning(last)) return "em execução, mas não recebe mensagem por esta tela";
  if (!PROVIDERS[last.provider]?.resumable) return `o provider ${last.provider} ainda não retoma conversa pelo harness`;
  if (!last.sessionId) return "este run não guardou a sessão do provider, não dá para continuar";
  return undefined;
}

interface Subagent {
  id: string;
  parent?: string;
  name?: string;
  task?: string;
  status: SubagentStatus;
  tokens?: number;
  ms?: number;
  startedAt?: number;
}

/** Junta os eventos de cada subagente na ordem de criação. */
export function subagentsOf(events: TranscriptEvent[]): Map<string, Subagent> {
  const out = new Map<string, Subagent>();
  for (const e of events) {
    if (e.t !== "subagent") continue;
    const s: Subagent = out.get(e.id) ?? { id: e.id, status: "running", startedAt: e.ts ? Date.parse(e.ts) : undefined };
    s.parent ??= e.scope;
    s.name = e.name ?? s.name;
    s.task = e.task ?? s.task;
    s.status = e.status ?? s.status;
    s.tokens = e.tokens ?? s.tokens;
    s.ms = e.ms ?? s.ms;
    out.set(e.id, s);
  }
  return out;
}

export interface AgentTask {
  id: string;
  title: string;
  status: TaskStatus;
}

/** A lista de tarefas de um escopo, na ordem de criação, com o estado mais recente de cada uma. */
export function tasksOf(events: TranscriptEvent[], scope?: string): AgentTask[] {
  const out = new Map<string, AgentTask>();
  for (const e of events) {
    if (e.t !== "task" || e.scope !== scope) continue;
    const known = out.get(e.id);
    out.set(e.id, { id: e.id, title: e.title ?? known?.title ?? `tarefa ${e.id}`, status: e.status ?? known?.status ?? "pending" });
  }
  return [...out.values()].filter((t) => t.status !== "deleted");
}

function subagentItems(owner: string, events: TranscriptEvent[], live: boolean, now: number): SessionItem[] {
  const all = [...subagentsOf(events).values()];
  const items: SessionItem[] = [];
  const add = (parent: string | undefined, depth: number) => {
    for (const s of all.filter((x) => x.parent === parent)) {
      const running = s.status === "running" && live;
      items.push({
        id: `${owner}${SEP}${s.id}`,
        kind: "subagent",
        depth,
        name: s.name ?? "subagente",
        task: s.task ?? "",
        // Dono encerrado com subagente aberto: foi interrompido junto.
        status: s.status === "running" && !live ? "cancelled" : s.status,
        ms: running && s.startedAt ? now - s.startedAt : s.ms,
        tokens: s.tokens,
        owner,
        scope: s.id,
        blocked: "subagente não recebe mensagem: quem fala com ele é o agente que o criou",
      });
      add(s.id, depth + 1);
    }
  };
  add(undefined, 1);
  return items;
}

/** A transcrição de uma conversa: a do main ou a dos runs da cadeia, em sequência. */
export function ownerEvents(data: TuiData, owner: string): TranscriptEvent[] {
  if (owner === "main") return data.sessions?.main ?? [];
  const runs = buildChains(data.sessions?.records ?? []).find((c) => c.id === owner)?.runs ?? [];
  const transcripts = data.sessions?.transcripts ?? {};
  if (runs.length === 1) return eventsOf(runs[0], transcripts[runs[0].id]);
  return runs.flatMap((r) => eventsOf(r, transcripts[r.id]));
}

/** Run anterior à transcrição: o que o record guardou, dito como tal. */
function eventsOf(r: RunRecord, events: TranscriptEvent[] | undefined): TranscriptEvent[] {
  if (events?.length) return events;
  const out: TranscriptEvent[] = [
    { t: "user", text: r.task },
    { t: "note", text: "sem transcrição deste run: abaixo, o resumo guardado no record" },
  ];
  if (r.thinking) out.push({ t: "thinking", text: r.thinking });
  if (r.output) out.push({ t: "text", text: r.output });
  if (!isRunning(r)) out.push({ t: "end", ok: r.exitCode === 0 && !r.cancelled, cancelled: r.cancelled, ms: r.durationMs, tokens: r.tokensUsed, costUsd: r.costUsd });
  return out;
}

/** A lista navegável, na ordem da tela. */
export function sessionItems(data: TuiData, open: string, maestroPending: number, now: number): SessionItem[] {
  const main = data.sessions?.main ?? [];
  // Do main, só os subagentes da última pergunta: os de antes já viraram história.
  const lastQuestion = main.map((e) => e.t === "user" && !e.scope).lastIndexOf(true);
  const items: SessionItem[] = [
    { id: "main", kind: "main", depth: 0, name: "main", task: "Maestro", status: maestroPending > 0 ? "running" : "idle", owner: "main" },
    ...subagentItems("main", main.slice(Math.max(0, lastQuestion)), maestroPending > 0, now),
  ];
  for (const chain of visibleChains(data.sessions?.records ?? [], open)) {
    const last = chain.runs[chain.runs.length - 1];
    const live = isRunning(last);
    const talks = live && Boolean(data.sessions?.live?.includes(last.id));
    const tokens = chain.runs.reduce((sum, r) => sum + (r.tokensUsed ?? 0), 0);
    const nested = subagentItems(chain.id, ownerEvents(data, chain.id), live, now);
    const expanded = live || open.split(SEP)[0] === chain.id;
    items.push({
      id: chain.id,
      kind: "run",
      depth: 0,
      name: last.agent,
      task: chain.runs[0].task,
      status: runStatus(last),
      ms: live ? now - Date.parse(last.startedAt) : chain.runs.reduce((sum, r) => sum + r.durationMs, 0),
      tokens: tokens || undefined,
      owner: chain.id,
      hiddenSubagents: expanded ? undefined : nested.length || undefined,
      last,
      blocked: talks ? undefined : blockedReason(last),
      live: talks ? last.id : undefined,
    });
    if (expanded) items.push(...nested);
  }
  return items;
}

export const openItem = (items: SessionItem[], open: string): SessionItem => items.find((i) => i.id === open) ?? items[0];
