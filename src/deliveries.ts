import type { JiraRestTracker, ParentIssue } from "./jira.js";
import { gh, type ReviewState } from "./revisor.js";
import { accentSoft, bold, faint, muted, ok, visibleWidth, warn } from "./theme.js";
import { clip, oneLine, spread, wrapCells } from "./tui/text.js";

export interface EpicRef {
  key: string;
  name: string;
}
export interface Reviewer {
  who: string;
  state?: ReviewState;
  old?: boolean;
}
export interface Delivery {
  repo: string;
  number: number;
  title: string;
  base: string;
  at: number;
  open?: boolean;
  draft?: boolean;
  reviewers?: Reviewer[];
  card?: string;
  epic?: EpicRef | null;
}
export interface Deliveries {
  list: Delivery[];
  partial: boolean;
  epicsUnread: boolean;
}

export const DELIVERY_DAYS = 7;
export const TIMELINE_MIN = 5;
const DAY_MS = 86_400_000;
const ZONE = "America/Sao_Paulo";
const LEGEND_BRANCH = 12;
const MAIN = /^(main|master)$/;
const KEY = /(?<![A-Z0-9])([A-Z][A-Z0-9_]*)-\d+(?!\d)/gi;

export function cardOf(title: string, branch: string, projects: string[]): string | undefined {
  for (const text of [title, branch]) {
    for (const [key, project] of text.matchAll(KEY)) if (!projects.length || projects.includes(project.toUpperCase())) return key.toUpperCase();
  }
  return undefined;
}

export const shortTitle = (title: string): string =>
  title.replace(/^[a-z]+(\([^)]*\))?(\[[^\]]*\])?!?:\s*/, "").replace(/^\[?[A-Z][A-Z0-9_]*-\d+\]?\s*[·:—-]?\s*/, "") || title;

const REVIEW = "nodes{author{__typename login} state commit{oid}}";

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

export function integrationBranch(list: Delivery[]): string | undefined {
  const sizes = [...groupBy(list.filter((d) => !MAIN.test(d.base)), (d) => d.base)].map(([base, group]) => ({ base, size: group.length }));
  return sizes.sort((a, b) => b.size - a.size)[0]?.base;
}

function groupBy<T>(list: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of list) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

function shortRepos(repos: string[]): (repo: string) => string {
  const heads = [...new Set(repos)].filter((r) => /^[^-]+-./.test(r)).map((r) => r.slice(0, r.indexOf("-") + 1));
  return (repo) => {
    const head = heads.find((h, n) => repo.startsWith(h) && heads.indexOf(h, n + 1) > 0);
    return oneLine(head ? repo.slice(head.length) : repo);
  };
}

function front(group: Delivery[], unread: boolean): string {
  const [d] = group;
  if (d.epic) return `${accentSoft(bold(d.epic.key))} ${oneLine(d.epic.name)}`;
  if (!d.card) return `${bold(oneLine(d.repo))} ${muted("sem card")}`;
  const note = unread && d.epic === undefined ? "épico não lido" : group.length > 1 ? oneLine(shortTitle(d.title)) : "";
  return `${accentSoft(bold(d.card))}${note && muted(` ${note}`)}`;
}

function pullsLine(group: Delivery[], short: (repo: string) => string, width: number, usual?: string): string {
  let line = "";
  let last = "";
  let shown = 0;
  for (const d of [...group.filter((d) => d.open), ...group.filter((d) => !d.open)]) {
    const main = MAIN.test(d.base);
    const base = (main && !d.open) || d.base === usual ? "" : muted(`→${oneLine(d.base)}`);
    const place = `${d.open ? warn("◇") : main ? ok("●") : "○"} ${short(d.repo)}${base}`;
    const next = place === last ? `${line} #${d.number}` : `${line}${line && "  "}${place} #${d.number}`;
    const left = group.length - shown - 1;
    if (shown && visibleWidth(next) + (left ? ` +${left}`.length : 0) > width) continue;
    line = next;
    last = place;
    shown++;
  }
  if (shown < group.length) line += ` ${muted(`+${group.length - shown}`)}`;
  return clip(group.length > 1 ? line : `${line} ${muted(oneLine(shortTitle(group[0].title)))}`, width);
}

const VOTE: Partial<Record<ReviewState, string>> = { APPROVED: "✅", CHANGES_REQUESTED: "🔴", COMMENTED: "💬" };

function openLines(d: Delivery, short: (repo: string) => string, width: number, usual?: string): string[] {
  const base = d.base === usual ? "" : muted(`→${oneLine(d.base)}`);
  const title = `${warn("◇")} ${short(d.repo)}${base} #${d.number} ${muted(`${d.draft ? "rascunho · " : ""}${oneLine(shortTitle(d.title))}`)}`;
  const people = d.reviewers ?? [];
  const room = Math.max(4, Math.floor((width - 2 * people.length) / Math.max(1, people.length)) - 3);
  const votes = people.map(({ who, state, old }) => {
    const note = state && old ? " (antigo)" : "";
    const name = clip(oneLine(who), Math.max(4, room - note.length));
    return `${VOTE[state!] ?? "⏳"} ${state ? name : muted(name)}${muted(note)}`;
  });
  return [clip(title, width), clip(`  ${people.length ? votes.join("  ") : warn("sem revisor chamado")}`, width)];
}

const RAIL = 8;
const ROOMY = 30;

export function timelineLines(read: Deliveries | undefined, now: number, width: number, height: number, error?: string): string[] {
  if (height < TIMELINE_MIN || (!read && !error)) return [];
  const usual = integrationBranch(read?.list ?? []);
  const primary = read?.list.find((d) => MAIN.test(d.base))?.base ?? "main";
  const legend = [`${warn("◇")} ${muted("aberta")}`, ...(usual ? [`○ ${muted(clip(oneLine(usual), LEGEND_BRANCH))}`] : []), `${ok("●")} ${muted(primary)}`].join(" ");
  const lines = [clip(spread(muted(`PRS · ${DELIVERY_DAYS}${width >= 48 ? " DIAS" : "D"}`), legend, width), width)];
  if (!read) return [...lines, ...wrapCells(`não li o GitHub: ${oneLine(error!)}`, width - 2).slice(0, TIMELINE_MIN - 1).map((line) => `  ${warn(line)}`)];
  if (!read.list.length) return [...lines, muted(`  nenhuma em ${DELIVERY_DAYS} dias`)];

  const roomy = height >= ROOMY;
  const detailed = roomy ? 3 : height >= 12 ? 1 : 0;
  const rail = (left: string, mark: string, text = "") => clip(`${left.padEnd(5)} ${faint(mark)}${text && ` ${text}`}`, width);
  const short = shortRepos(read.list.map((d) => d.repo));
  const days = [...groupBy(read.list, (d) => dayOf(d.at))];
  const names = new Map([[dayOf(now), "hoje"], [dayOf(now - DAY_MS), "ontem"]]);
  const blocks: { lines: string[]; pulls: number }[] = [];
  days.forEach(([day, list], i) => {
    const cut = read.partial && i === days.length - 1;
    const count = `${list.length}${cut ? "+" : ""} ${list.length === 1 && !cut ? "PR" : "PRs"}`;
    const rule = `┬${"─".repeat(Math.max(1, width - RAIL - count.length))}`;
    let before = [...(i || roomy ? [""] : []), clip(`${bold((names.get(day) ?? day).padEnd(5))} ${faint(rule)} ${muted(count)}`, width)];
    for (const group of groupBy(list, (d) => d.epic?.key ?? d.card ?? d.repo).values()) {
      const hour = muted(hourOf(group[0].at));
      const own = group.filter((d) => d.open).slice(0, detailed);
      const others = group.filter((d) => !own.includes(d));
      const body = [...own.flatMap((d) => openLines(d, short, width - RAIL, usual)), ...(others.length ? [pullsLine(others, short, width - RAIL, usual)] : [])];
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
