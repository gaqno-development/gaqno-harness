import type { JiraRestTracker, ParentIssue } from "./jira.js";
import { gh } from "./revisor.js";
import { accentSoft, bold, faint, muted, ok, visibleWidth, warn } from "./theme.js";
import { clip, oneLine, spread } from "./tui/text.js";

/** As PRs mescladas da conta, dia a dia, com o épico de cada uma: o avanço das frentes no tempo. */
export interface EpicRef {
  key: string;
  name: string;
}
export interface Delivery {
  repo: string;
  number: number;
  title: string;
  base: string;
  mergedAt: number;
  card?: string;
  /** O épico, ou o próprio card quando ele não tem um. `null`: o card não existe no Jira. Ausente: não foi lido. */
  epic?: EpicRef | null;
}
export interface Deliveries {
  /** Da mais nova para a mais antiga. */
  list: Delivery[];
  /** O período tem mais PRs do que a busca trouxe. */
  partial: boolean;
  epicsUnread: boolean;
}

export const DELIVERY_DAYS = 7;
/** Título, dia, épico, uma PR e a contagem do resto: menos que isso não é uma linha do tempo. */
export const TIMELINE_MIN = 5;
const DAY_MS = 86_400_000;
const ZONE = "America/Sao_Paulo";
const MAIN = /^(main|master)$/;
const KEY = /(?<![A-Z0-9])([A-Z][A-Z0-9_]*)-\d+(?!\d)/gi;

/** O card da PR: o título manda, a branch completa. Só projeto acompanhado, quando há lista: "UTF-8" também parece chave. */
export function cardOf(title: string, branch: string, projects: string[]): string | undefined {
  for (const text of [title, branch]) {
    for (const [key, project] of text.matchAll(KEY)) if (!projects.length || projects.includes(project.toUpperCase())) return key.toUpperCase();
  }
  return undefined;
}

/** O título sem o prefixo do commit e sem a chave, que o bloco já mostra. */
export const shortTitle = (title: string): string =>
  title.replace(/^[a-z]+(\([^)]*\))?(\[[^\]]*\])?!?:\s*/, "").replace(/^\[?[A-Z][A-Z0-9_]*-\d+\]?\s*[·:—-]?\s*/, "") || title;

export function mergedQuery(org: string, me: string, now: number): string {
  const since = new Date(now - DELIVERY_DAYS * DAY_MS).toISOString().slice(0, 10);
  const search = `org:${org} is:pr is:merged author:${me} merged:>=${since} sort:updated-desc`;
  return `{search(type:ISSUE,first:100,query:${JSON.stringify(search)}){issueCount nodes{... on PullRequest{number title baseRefName headRefName mergedAt repository{nameWithOwner}}}}}`;
}

type Raw = { number: number; title: string; baseRefName: string; headRefName: string; mergedAt: string; repository: { nameWithOwner: string } };

export function deliveriesReader(deps: { org: string; me?: string; projects: string[]; epics: (keys: string[]) => Promise<Map<string, EpicRef | null>>; gh?: (args: string[]) => Promise<string> }): (now?: number) => Promise<Deliveries> {
  return async (now = Date.now()) => {
    const answer = await (deps.gh ?? gh)(["api", "graphql", "-f", `query=${mergedQuery(deps.org, deps.me ?? "@me", now)}`]);
    const { issueCount, nodes } = (JSON.parse(answer) as { data: { search: { issueCount: number; nodes: Raw[] } } }).data.search;
    const list = nodes
      .filter((n) => n?.number)
      .map((n): Delivery => ({ repo: n.repository.nameWithOwner.split("/")[1], number: n.number, title: n.title, base: n.baseRefName, mergedAt: Date.parse(n.mergedAt), card: cardOf(n.title, n.headRefName, deps.projects) }))
      .sort((a, b) => b.mergedAt - a.mergedAt);
    const cards = [...new Set(list.flatMap((d) => d.card ?? []))];
    const epics = cards.length ? await deps.epics(cards).catch(() => new Map<string, EpicRef | null>()) : new Map<string, EpicRef | null>();
    for (const d of list) if (d.card) d.epic = epics.get(d.card);
    return { list, partial: issueCount > list.length, epicsUnread: cards.some((key) => !epics.has(key)) };
  };
}

/** Uma chave inexistente faz o Jira recusar o lote inteiro: aí o lote é dividido até sobrar só ela. */
async function readParents(tracker: Pick<JiraRestTracker, "parents">, keys: string[]): Promise<ParentIssue[]> {
  try {
    return await tracker.parents(keys);
  } catch (err) {
    if (!/respondeu 400/.test((err as Error).message)) throw err;
    if (keys.length === 1) return [];
    const half = Math.ceil(keys.length / 2);
    return (await Promise.all([readParents(tracker, keys.slice(0, half)), readParents(tracker, keys.slice(half))])).flat();
  }
}

/** O épico de cada card, inclusive dos já concluídos. Subtarefa sobe pela história; card solto é a própria frente, como no board. */
export async function epicsOf(tracker: Pick<JiraRestTracker, "parents">, keys: string[]): Promise<Map<string, EpicRef | null>> {
  const known = new Map<string, ParentIssue>();
  let asking = [...new Set(keys)];
  for (let level = 0; level < 3 && asking.length; level++) {
    for (const issue of await readParents(tracker, asking)) known.set(issue.key, issue);
    asking = [...new Set(asking.flatMap((key) => known.get(key)?.parent ?? []))].filter((key) => !known.has(key));
  }
  const climb = (key: string | undefined, left = 3): EpicRef | null => {
    const issue = key && left ? known.get(key) : undefined;
    return !issue ? null : issue.epic ? { key: issue.key, name: issue.summary } : climb(issue.parent, left - 1);
  };
  const self = (key: string): EpicRef | null => (known.has(key) ? { key, name: known.get(key)!.summary } : null);
  return new Map(keys.map((key) => [key, climb(key) ?? self(key)]));
}

const dayOf = (at: number): string => new Date(at).toLocaleDateString("pt-BR", { timeZone: ZONE, day: "2-digit", month: "2-digit" });
const hourOf = (at: number): string => new Date(at).toLocaleTimeString("pt-BR", { timeZone: ZONE, hour: "2-digit", minute: "2-digit" });

function groupBy<T>(list: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of list) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

/** O começo que todos os repositórios repetem ("empresa-") só gasta a coluna. */
function sharedPrefix(repos: string[]): number {
  const [first, ...rest] = [...new Set(repos)];
  if (!rest.length) return 0;
  const end = first.indexOf("-") + 1;
  return end && rest.every((r) => r.startsWith(first.slice(0, end)) && r.length > end) ? end : 0;
}

/** A frente que andou. Card que o Jira não devolveu se explica pelo título da última PR. */
function front(group: Delivery[], unread: boolean): string {
  const [d] = group;
  if (d.epic) return `${accentSoft(bold(d.epic.key))} ${oneLine(d.epic.name)}`;
  if (!d.card) return muted("sem card");
  const note = unread && d.epic === undefined ? "épico não lido" : group.length > 1 ? oneLine(shortTitle(d.title)) : "";
  return `${accentSoft(bold(d.card))}${note && muted(` ${note}`)}`;
}

/** As PRs de um épico no dia, da mais nova para a mais antiga, até onde couber. Sozinha, a PR leva o título. */
function pullsLine(group: Delivery[], skip: number, width: number): string {
  let line = "";
  let last = "";
  let shown = 0;
  for (const d of group) {
    const main = MAIN.test(d.base);
    const base = main || d.base === "staging" ? "" : muted(`→${oneLine(d.base)}`);
    // Destino e repositório só se repetem quando mudam.
    const place = `${main ? ok("●") : "○"} ${oneLine(d.repo.slice(skip))}${base}`;
    const next = place === last ? `${line} #${d.number}` : `${line}${line && "  "}${place} #${d.number}`;
    const left = group.length - shown - 1;
    // A que não cabe entra na soma, e uma mais curta ainda pode entrar.
    if (shown && visibleWidth(next) + (left ? ` +${left}`.length : 0) > width) continue;
    line = next;
    last = place;
    shown++;
  }
  if (shown < group.length) line += ` ${muted(`+${group.length - shown}`)}`;
  return clip(group.length > 1 ? line : `${line} ${muted(oneLine(shortTitle(group[0].title)))}`, width);
}

/** A hora e o trilho ocupam sempre as mesmas colunas, e o texto começa depois deles. */
const RAIL = 8;
/** Com esta altura, as frentes do dia ganham uma linha de respiro entre elas. */
const ROOMY = 30;

/**
 * O bloco da coluna lateral: o dia abre um trilho, e cada épico é um ponto nele,
 * com a hora da última PR à esquerda. `○` foi para staging, `●` para main.
 */
export function timelineLines(read: Deliveries | undefined, now: number, width: number, height: number, error?: string): string[] {
  if (height < TIMELINE_MIN || (!read && !error)) return [];
  const lines = [clip(spread(muted(width >= 48 ? `PRS MESCLADAS · ${DELIVERY_DAYS} DIAS` : "PRS MESCLADAS"), `○ ${muted("staging")} ${ok("●")} ${muted("main")}`, width), width)];
  if (!read) return [...lines, clip(`  ${warn(`não li o GitHub: ${oneLine(error!)}`)}`, width)];
  if (!read.list.length) return [...lines, muted(`  nenhuma em ${DELIVERY_DAYS} dias`)];

  const roomy = height >= ROOMY;
  const rail = (left: string, mark: string, text = "") => clip(`${left.padEnd(5)} ${faint(mark)}${text && ` ${text}`}`, width);
  const skip = sharedPrefix(read.list.map((d) => d.repo));
  const days = [...groupBy(read.list, (d) => dayOf(d.mergedAt))];
  const names = new Map([[dayOf(now), "hoje"], [dayOf(now - DAY_MS), "ontem"]]);
  const blocks: { lines: string[]; pulls: number }[] = [];
  days.forEach(([day, list], i) => {
    // A busca parcial pode ter cortado o dia mais antigo no meio.
    const cut = read.partial && i === days.length - 1;
    const count = `${list.length}${cut ? "+" : ""} ${list.length === 1 && !cut ? "PR" : "PRs"}`;
    const rule = `┬${"─".repeat(Math.max(1, width - RAIL - count.length))}`;
    let before = [...(i || roomy ? [""] : []), clip(`${bold((names.get(day) ?? day).padEnd(5))} ${faint(rule)} ${muted(count)}`, width)];
    for (const group of groupBy(list, (d) => d.epic?.key ?? d.card ?? "").values()) {
      const hour = muted(hourOf(group[0].mergedAt));
      blocks.push({ lines: [...before, rail(hour, "├", front(group, read.epicsUnread)), rail("", "│", pullsLine(group, skip, width - RAIL))], pulls: group.length });
      before = roomy ? [rail("", "│")] : [];
    }
  });

  const needed = blocks.reduce((sum, b) => sum + b.lines.length, lines.length);
  const limit = needed <= height ? height : height - 1;
  let shown = 0;
  for (const { lines: own } of blocks) {
    if (lines.length + own.length > limit) break;
    lines.push(...own);
    shown++;
  }
  const rest = blocks.slice(shown).reduce((sum, b) => sum + b.pulls, 0);
  if (rest) lines.push(muted(clip(`+${rest}${read.partial ? " ou mais" : ""} ${rest === 1 && !read.partial ? "PR que não coube" : "PRs que não couberam"}`, width)));
  return lines;
}
