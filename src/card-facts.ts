import { NO_ORG } from "./scope.js";
import type { Question } from "./questions.js";
import { gh, pullState, type Pull } from "./revisor.js";
import type { TrackerIssue } from "./tracker.js";
import { runOutcome, type RunRecord } from "./types.js";
import { deliverySummary, parseVerdict } from "./verdict.js";

/**
 * O que separa um card ativo de um parado: última movimentação, PR e
 * impedimento. Só fatos com origem. O que não foi lido fica fora dos mapas e
 * sai como "não consultado"; concluir que parou é de quem lê.
 */
export type CardPull = Pick<Pull, "repo" | "number" | "state" | "base" | "updatedAt">;
export interface CardPulls {
  list: CardPull[];
  /** PRs que só mencionam o card no texto: não são dele, mas também não são ausência. */
  cited: number;
  /** A busca achou mais PRs do que leu. */
  partial: boolean;
}
export interface Read<T> {
  at: number;
  value: T;
}
export interface CardFacts {
  pulls: Map<string, Read<CardPulls>>;
  /** A marcação de impedimento (Flagged) do Jira. */
  flagged: Map<string, Read<boolean>>;
  questions: Question[];
}

const TTL_MS = 5 * 60_000;
const WAIT_MS = 8_000;
const MAX_PULLS = 3;
const TEXT_MAX = 120;
const ZONE = "America/Sao_Paulo";

export const CARD_FACTS_LEGEND = `(horários de Brasília; "não registrado" = consultado e sem nada; "não consultado" = a leitura falhou, então não é ausência; data antiga sozinha não prova que o card parou)`;

const clock = (at: number): string => new Date(at).toLocaleTimeString("pt-BR", { timeZone: ZONE, hour: "2-digit", minute: "2-digit" });
const year = (at: number): string => new Date(at).toLocaleDateString("pt-BR", { timeZone: ZONE, year: "numeric" });
const when = (at: number, now: number): string =>
  `${new Date(at).toLocaleDateString("pt-BR", { timeZone: ZONE, day: "2-digit", month: "2-digit" })}${year(at) === year(now) ? "" : `/${year(at)}`} ${clock(at)}`;
const short = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= TEXT_MAX ? line : `${line.slice(0, TEXT_MAX - 1)}…`;
};
const pullLabel = (p: CardPull): string => `${p.repo.split("/")[1] ?? p.repo}#${p.number}`;
const lastSign = (r: RunRecord): number => Date.parse(r.updatedAt ?? r.startedAt);

function movement(issue: TrackerIssue, runs: RunRecord[], pulls: Read<CardPulls> | undefined, now: number): string {
  const signs = [
    ...(issue.updated ? [{ at: Date.parse(issue.updated), from: "mudança no Jira" }] : []),
    ...runs.map((r) => ({ at: lastSign(r), from: `run de ${r.agent}` })),
    ...(pulls?.value.list ?? []).map((p) => ({ at: p.updatedAt, from: `PR ${pullLabel(p)}` })),
  ].filter((s) => Number.isFinite(s.at));
  if (!signs.length) return pulls ? "não registrada" : "não consultada";
  const last = signs.reduce((a, b) => (b.at > a.at ? b : a));
  return `${when(last.at, now)} (${last.from}${pulls ? "" : "; PR não consultado"})`;
}

function pullsText(read: Read<CardPulls> | undefined, now: number): string {
  if (!read) return "não consultado";
  const { list, cited, partial } = read.value;
  const age = now - read.at > TTL_MS ? ` (lido às ${clock(read.at)})` : "";
  if (!list.length) return `${partial ? "não achado em busca parcial" : "não registrado"}${cited ? ` (citado em ${cited})` : ""}${age}`;
  const open = (p: CardPull) => Number(p.state === "aberta" || p.state === "rascunho");
  const sorted = [...list].sort((a, b) => open(b) - open(a) || b.updatedAt - a.updatedAt);
  const shown = sorted.slice(0, MAX_PULLS).map((p) => `${pullLabel(p)} ${p.state} → ${p.base}`);
  const rest = list.length - shown.length;
  if (rest || partial) shown.push(`+${rest}${partial ? " ou mais" : ""}`);
  return shown.join(", ") + age;
}

/** O relatório BLOQUEADO vale até o mesmo agente concluir outro run no card. Records antigos não têm o veredito gravado, então ele sai da resposta. */
function blockedReports(runs: RunRecord[], now: number): string[] {
  const last = new Map<string, RunRecord>();
  for (const r of runs) if (runOutcome(r) === "ok" && !(lastSign(last.get(r.agent) ?? r) > lastSign(r))) last.set(r.agent, r);
  return [...last.values()]
    .filter((r) => (r.verdict ?? parseVerdict(r.output)) === "bloqueado")
    .map((r) => `relatório de ${r.agent} em ${when(lastSign(r), now)}: ${short(r.summary ?? deliverySummary(r.output))}`);
}

function impediment(key: string, runs: RunRecord[], facts: CardFacts, now: number): string {
  const flag = facts.flagged.get(key);
  const found = [
    ...blockedReports(runs, now),
    ...facts.questions.filter((q) => q.key === key).map((q) => `pergunta aberta ao usuário desde ${when(Date.parse(q.ts), now)}: ${short(q.text)}`),
    ...(!flag ? ["marcação no Jira não consultada"] : flag.value ? [`marcado no Jira${now - flag.at > TTL_MS ? ` (lido às ${clock(flag.at)})` : ""}`] : []),
  ];
  return found.join("; ") || "não registrado";
}

/** A linha que vai embaixo do card no retrato. */
export function cardFactsLine(issue: TrackerIssue, records: RunRecord[], facts: CardFacts, now: number): string {
  const runs = records.filter((r) => (r.card ?? r.epic) === issue.key);
  const pulls = facts.pulls.get(issue.key);
  return `última movimentação: ${movement(issue, runs, pulls, now)} · PR: ${pullsText(pulls, now)} · impedimento: ${impediment(issue.key, runs, facts, now)}`;
}

/** Espera até o prazo; o trabalho segue em segundo plano. */
export async function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} não respondeu em ${ms / 1000}s`)), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Leitura em lotes paralelos, com o último valor bom de cada chave guardado. Quem falhou ou atrasou não derruba os outros. */
export class KeyedReader<T> {
  private known = new Map<string, Read<T>>();
  private reading = new Map<string, Promise<void>>();
  constructor(private read: (keys: string[]) => Promise<Map<string, T>>, private opts: { batch: number; ttlMs: number }) {}

  async get(keys: string[], waitMs: number, now = Date.now()): Promise<Map<string, Read<T>>> {
    const stale = keys.filter((k) => !this.reading.has(k) && now - (this.known.get(k)?.at ?? -Infinity) > this.opts.ttlMs);
    for (let i = 0; i < stale.length; i += this.opts.batch) this.start(stale.slice(i, i + this.opts.batch));
    const pending = keys.flatMap((k) => this.reading.get(k) ?? []);
    if (pending.length) await within(Promise.all(pending), waitMs, "a consulta").catch(() => {});
    return new Map(keys.flatMap((k) => (this.known.has(k) ? [[k, this.known.get(k)!] as const] : [])));
  }

  private start(batch: string[]): void {
    const work = this.read(batch)
      .then((found) => found.forEach((value, key) => this.known.set(key, { at: Date.now(), value })), () => {})
      .finally(() => batch.forEach((key) => this.reading.delete(key)));
    for (const key of batch) this.reading.set(key, work);
  }
}

type RawPull = {
  number: number; title: string; state: string; isDraft: boolean; baseRefName: string; headRefName: string; updatedAt: string;
  repository: { nameWithOwner: string }; commits: { nodes: { commit: { messageHeadline: string } }[] };
};
type RawSearch = { issueCount: number; nodes: RawPull[] };

/** Uma busca por card, várias na mesma consulta. A chave entre aspas: sem elas, ABC-10 acha qualquer PR de número 10. */
export function pullsQuery(org: string, keys: string[]): string {
  const fields = "issueCount nodes{... on PullRequest{number title state isDraft baseRefName headRefName updatedAt repository{nameWithOwner} commits(last:100){nodes{commit{messageHeadline}}}}}";
  return `{${keys.map((key, i) => `k${i}:search(type:ISSUE,first:20,query:${JSON.stringify(`org:${org} is:pr "${key}" sort:updated-desc`)}){${fields}}`).join(" ")}}`;
}

/** O PR é do card quando a chave está no título, na branch ou num commit (épico numa branch só). */
export function toCardPulls(key: string, found: RawSearch): CardPulls {
  const mark = new RegExp(`(?<![A-Z0-9_])${key}(?!\\d)`, "i");
  const nodes = found.nodes.filter((n) => n?.number);
  const own = nodes.filter((n) => [n.title, n.headRefName, ...n.commits.nodes.map((c) => c.commit.messageHeadline)].some((text) => mark.test(text)));
  return {
    list: own.map((n) => ({ repo: n.repository.nameWithOwner, number: n.number, state: pullState(n), base: n.baseRefName, updatedAt: Date.parse(n.updatedAt) })),
    cited: nodes.length - own.length,
    partial: found.issueCount > nodes.length,
  };
}

/** Sem organização a busca varreria o GitHub inteiro; sem Jira não há marcação: nos dois casos fica "não consultado". */
export function cardFactsReader(deps: { org?: string; gh?: (args: string[]) => Promise<string>; search?: (jql: string) => Promise<{ key: string }[]> }): (keys: string[], questions: Question[]) => Promise<CardFacts> {
  const run = deps.gh ?? gh;
  const pulls = new KeyedReader<CardPulls>(async (keys) => {
    if (!deps.org) throw new Error(NO_ORG);
    const { data } = JSON.parse(await run(["api", "graphql", "-f", `query=${pullsQuery(deps.org, keys)}`])) as { data: Record<string, RawSearch> };
    return new Map(keys.map((key, i) => [key, toCardPulls(key, data[`k${i}`])]));
  }, { batch: 10, ttlMs: TTL_MS });
  const flagged = new KeyedReader<boolean>(async (keys) => {
    if (!deps.search) throw new Error("Jira não configurado");
    const marked = new Set((await deps.search(`key in (${keys.join(", ")}) AND Flagged is not EMPTY`)).map((i) => i.key));
    return new Map(keys.map((key) => [key, marked.has(key)]));
  }, { batch: 50, ttlMs: TTL_MS });
  return async (keys, questions) => {
    const valid = [...new Set(keys)].filter((key) => /^[A-Z][A-Z0-9_]*-\d+$/.test(key));
    const [p, f] = await Promise.all([pulls.get(valid, WAIT_MS), flagged.get(valid, WAIT_MS)]);
    return { pulls: p, flagged: f, questions };
  };
}
