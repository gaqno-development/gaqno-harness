import type { JiraRestTracker, ParentIssue } from "./jira.js";
import { gh, type ReviewState } from "./revisor.js";
import { accentSoft, bold, faint, muted, ok, visibleWidth, warn } from "./theme.js";
import { clip, oneLine, spread, wrapCells } from "./tui/text.js";

/** As PRs da conta, abertas e mescladas, dia a dia, com o épico de cada uma: o avanço das frentes no tempo. */
export interface EpicRef {
  key: string;
  name: string;
}
export interface Reviewer {
  who: string;
  /** Ausente: pediram o review e ele ainda não veio. */
  state?: ReviewState;
  /** O voto é de um commit anterior ao atual. */
  old?: boolean;
}
export interface Delivery {
  repo: string;
  number: number;
  title: string;
  base: string;
  /** Quando foi mesclada; a aberta conta pelo dia em que abriu. */
  at: number;
  open?: boolean;
  draft?: boolean;
  /** Quem revisa a PR aberta; vazio, ninguém foi chamado. */
  reviewers?: Reviewer[];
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

const REVIEW = "nodes{author{__typename login} state commit{oid}}";

/** `also` são repositórios fora da organização, no formato dono/nome. */
export function pullsQuery(org: string, me: string, now: number, also: string[] = []): string {
  const since = new Date(now - DELIVERY_DAYS * DAY_MS).toISOString().slice(0, 10);
  const scope = [`org:${org}`, ...also.filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r)).map((r) => `repo:${r}`)].join(" ");
  const search = (name: string, which: string, more = "") =>
    `${name}:search(type:ISSUE,first:100,query:${JSON.stringify(`${scope} is:pr author:${me} ${which}:>=${since} sort:updated-desc`)}){issueCount nodes{... on PullRequest{number title baseRefName headRefName createdAt mergedAt repository{nameWithOwner}${more}}}}`;
  return `{${search("merged", "is:merged merged")} ${search("open", "is:open created", ` isDraft headRefOid reviewRequests(first:10){nodes{requestedReviewer{... on User{login} ... on Team{name}}}} votes:latestOpinionatedReviews(first:10){${REVIEW}} latest:latestReviews(first:10){${REVIEW}}`)}}`;
}

type Raw = { number: number; title: string; baseRefName: string; headRefName: string; createdAt: string; mergedAt: string | null; repository: { nameWithOwner: string } } & Partial<RawReviews>;
type RawVote = { author?: { __typename: string; login: string } | null; state: ReviewState; commit?: { oid: string } | null };
interface RawReviews {
  isDraft: boolean;
  headRefOid: string;
  reviewRequests: { nodes: { requestedReviewer?: { login?: string; name?: string } | null }[] };
  votes: { nodes: RawVote[] };
  latest: { nodes: RawVote[] };
}

/** O pedido em aberto vale mais que o voto antigo; aprovar ou pedir mudança vale mais que comentar depois. Robô só conta se votou. */
function reviewersOf(r: Raw, me: string): Reviewer[] {
  const out = new Map<string, Reviewer>();
  const vote = ({ author, state, commit }: RawVote) => author && author.login !== me && out.set(author.login, { who: author.login, state, old: commit?.oid !== r.headRefOid });
  for (const v of r.latest?.nodes ?? []) if (v.state === "COMMENTED" && v.author?.__typename === "User") vote(v);
  for (const v of r.votes?.nodes ?? []) if (v.state !== "DISMISSED") vote(v);
  for (const { requestedReviewer: q } of r.reviewRequests?.nodes ?? []) if (q?.login ?? q?.name) out.set((q.login ?? q.name)!, { who: (q.login ?? q.name)! });
  return [...out.values()].sort((a, b) => a.who.localeCompare(b.who));
}

export function deliveriesReader(deps: { org: string; me?: string; also?: string[]; projects: string[]; epics: (keys: string[]) => Promise<Map<string, EpicRef | null>>; gh?: (args: string[]) => Promise<string> }): (now?: number) => Promise<Deliveries> {
  return async (now = Date.now()) => {
    const answer = await (deps.gh ?? gh)(["api", "graphql", "-f", `query=${pullsQuery(deps.org, deps.me ?? "@me", now, deps.also)}`]);
    type Page = { issueCount: number; nodes: Raw[] };
    const { merged, open } = (JSON.parse(answer) as { data: { merged: Page; open: Page } }).data;
    // Mesclada entre uma busca e a outra, a PR vem nas duas: vale a mesclada.
    const seen = new Map([...open.nodes, ...merged.nodes].filter((n) => n?.number).map((n) => [`${n.repository.nameWithOwner}#${n.number}`, n]));
    const list = [...seen.values()]
      .map((n): Delivery => ({ repo: n.repository.nameWithOwner.split("/")[1], number: n.number, title: n.title, base: n.baseRefName, at: Date.parse(n.mergedAt ?? n.createdAt), open: !n.mergedAt, ...(n.mergedAt ? {} : { draft: n.isDraft, reviewers: reviewersOf(n, deps.me ?? "") }), card: cardOf(n.title, n.headRefName, deps.projects) }))
      .sort((a, b) => b.at - a.at);
    const cards = [...new Set(list.flatMap((d) => d.card ?? []))];
    const epics = cards.length ? await deps.epics(cards).catch(() => new Map<string, EpicRef | null>()) : new Map<string, EpicRef | null>();
    for (const d of list) if (d.card) d.epic = epics.get(d.card);
    return { list, partial: [merged, open].some((page) => page.issueCount > page.nodes.length), epicsUnread: cards.some((key) => !epics.has(key)) };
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

/** O nome curto do repositório: o começo que vários repetem ("empresa-") só gasta a coluna. */
function shortRepos(repos: string[]): (repo: string) => string {
  const heads = [...new Set(repos)].filter((r) => /^[^-]+-./.test(r)).map((r) => r.slice(0, r.indexOf("-") + 1));
  return (repo) => {
    const head = heads.find((h, n) => repo.startsWith(h) && heads.indexOf(h, n + 1) > 0);
    return oneLine(head ? repo.slice(head.length) : repo);
  };
}

/** A frente que andou. Card que o Jira não devolveu se explica pelo título da última PR. */
function front(group: Delivery[], unread: boolean): string {
  const [d] = group;
  if (d.epic) return `${accentSoft(bold(d.epic.key))} ${oneLine(d.epic.name)}`;
  if (!d.card) return `${bold(oneLine(d.repo))} ${muted("sem card")}`;
  const note = unread && d.epic === undefined ? "épico não lido" : group.length > 1 ? oneLine(shortTitle(d.title)) : "";
  return `${accentSoft(bold(d.card))}${note && muted(` ${note}`)}`;
}

/** As PRs de um épico no dia, as abertas antes, até onde couber. Sozinha, a PR leva o título. */
function pullsLine(group: Delivery[], short: (repo: string) => string, width: number): string {
  let line = "";
  let last = "";
  let shown = 0;
  for (const d of [...group.filter((d) => d.open), ...group.filter((d) => !d.open)]) {
    const main = MAIN.test(d.base);
    const base = (main && !d.open) || d.base === "staging" ? "" : muted(`→${oneLine(d.base)}`);
    // Destino e repositório só se repetem quando mudam.
    const place = `${d.open ? warn("◇") : main ? ok("●") : "○"} ${short(d.repo)}${base}`;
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

/** Os mesmos sinais da aba Revisor. */
const VOTE: Partial<Record<ReviewState, string>> = { APPROVED: "✅", CHANGES_REQUESTED: "🔴", COMMENTED: "💬" };

/** A PR aberta em duas linhas: o que é, e o que cada revisor respondeu. */
function openLines(d: Delivery, short: (repo: string) => string, width: number): string[] {
  const base = d.base === "staging" ? "" : muted(`→${oneLine(d.base)}`);
  const title = `${warn("◇")} ${short(d.repo)}${base} #${d.number} ${muted(`${d.draft ? "rascunho · " : ""}${oneLine(shortTitle(d.title))}`)}`;
  const people = d.reviewers ?? [];
  // Todos aparecem: faltando largura, cada nome cede um pedaço.
  const room = Math.max(4, Math.floor((width - 2 * people.length) / Math.max(1, people.length)) - 3);
  const votes = people.map(({ who, state, old }) => {
    const note = state && old ? " (antigo)" : "";
    const name = clip(oneLine(who), Math.max(4, room - note.length));
    return `${VOTE[state!] ?? "⏳"} ${state ? name : muted(name)}${muted(note)}`;
  });
  return [clip(title, width), clip(`  ${people.length ? votes.join("  ") : warn("sem revisor chamado")}`, width)];
}

/** A hora e o trilho ocupam sempre as mesmas colunas, e o texto começa depois deles. */
const RAIL = 8;
/** Com esta altura, as frentes do dia ganham uma linha de respiro entre elas. */
const ROOMY = 30;

/**
 * O bloco da coluna lateral: o dia abre um trilho, e cada épico é um ponto nele,
 * com a hora da última PR à esquerda. `◇` está aberta, `○` foi para staging, `●` para main.
 */
export function timelineLines(read: Deliveries | undefined, now: number, width: number, height: number, error?: string): string[] {
  if (height < TIMELINE_MIN || (!read && !error)) return [];
  const lines = [clip(spread(muted(`PRS · ${DELIVERY_DAYS}${width >= 48 ? " DIAS" : "D"}`), `${warn("◇")} ${muted("aberta")} ○ ${muted("staging")} ${ok("●")} ${muted("main")}`, width), width)];
  if (!read) return [...lines, ...wrapCells(`não li o GitHub: ${oneLine(error!)}`, width - 2).slice(0, TIMELINE_MIN - 1).map((line) => `  ${warn(line)}`)];
  if (!read.list.length) return [...lines, muted(`  nenhuma em ${DELIVERY_DAYS} dias`)];

  const roomy = height >= ROOMY;
  // Com pouca altura, o detalhe das abertas não pode tomar o lugar da própria linha do tempo.
  const detailed = roomy ? 3 : height >= 12 ? 1 : 0;
  const rail = (left: string, mark: string, text = "") => clip(`${left.padEnd(5)} ${faint(mark)}${text && ` ${text}`}`, width);
  const short = shortRepos(read.list.map((d) => d.repo));
  const days = [...groupBy(read.list, (d) => dayOf(d.at))];
  const names = new Map([[dayOf(now), "hoje"], [dayOf(now - DAY_MS), "ontem"]]);
  const blocks: { lines: string[]; pulls: number }[] = [];
  days.forEach(([day, list], i) => {
    // A busca parcial pode ter cortado o dia mais antigo no meio.
    const cut = read.partial && i === days.length - 1;
    const count = `${list.length}${cut ? "+" : ""} ${list.length === 1 && !cut ? "PR" : "PRs"}`;
    const rule = `┬${"─".repeat(Math.max(1, width - RAIL - count.length))}`;
    let before = [...(i || roomy ? [""] : []), clip(`${bold((names.get(day) ?? day).padEnd(5))} ${faint(rule)} ${muted(count)}`, width)];
    for (const group of groupBy(list, (d) => d.epic?.key ?? d.card ?? d.repo).values()) {
      const hour = muted(hourOf(group[0].at));
      const own = group.filter((d) => d.open).slice(0, detailed);
      const others = group.filter((d) => !own.includes(d));
      const body = [...own.flatMap((d) => openLines(d, short, width - RAIL)), ...(others.length ? [pullsLine(others, short, width - RAIL)] : [])];
      blocks.push({ lines: [...before, rail(hour, "├", front(group, read.epicsUnread)), ...body.map((line) => rail("", "│", line))], pulls: group.length });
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
