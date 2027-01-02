import { dirname, isAbsolute, join, relative } from "node:path";
import { git } from "./commit.js";
import type { TranscriptEvent } from "./transcript.js";
import type { RunRecord } from "./types.js";

export interface AgentFile {
  path: string;
  kind: "new" | "changed" | "deleted" | "read";
  added?: number;
  removed?: number;
  active?: boolean;
}

export interface AgentFiles {
  runId: string;
  root: string;
  files: AgentFile[];
}

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const MAX_READ = 20;

function pathsOf(event: Extract<TranscriptEvent, { t: "tool" }>, cwd: string, root: string, known: Set<string>): string[] {
  const detail = event.summary.slice(event.name.length + 2);
  const local = (path: string) => {
    const rel = relative(root, isAbsolute(path) ? path : join(cwd, path));
    return rel.startsWith("..") ? path : rel;
  };
  if (event.name === "Read" || EDIT_TOOLS.has(event.name)) return detail ? [local(detail)] : [];
  if (event.name !== "Bash") return [];
  return [...new Set((detail.match(/[^\s'"`;|&<>=:,]+/g) ?? []).map(local))].filter((p) => known.has(p));
}

export function agentFiles(run: RunRecord, events: TranscriptEvent[], root: string, changed: AgentFile[], known: Set<string>): AgentFiles {
  const files = new Map<string, AgentFile>();
  let current: string[] = [];
  for (const event of events) {
    if (event.t !== "tool") continue;
    const paths = pathsOf(event, run.cwd ?? root, root, known);
    if (paths.length) current = paths;
    for (const path of paths) {
      const kind = EDIT_TOOLS.has(event.name) || files.get(path)?.kind === "changed" ? "changed" : "read";
      files.delete(path);
      files.set(path, { path, kind });
    }
  }
  for (const file of changed) files.set(file.path, file);
  if (run.status === "running" && !run.orphan) for (const path of current) files.set(path, { ...files.get(path)!, active: true });
  const all = [...files.values()];
  const read = all.filter((f) => f.kind === "read" && !f.active);
  const old = new Set(read.slice(0, Math.max(0, read.length - MAX_READ)));
  return { runId: run.id, root, files: all.filter((f) => !old.has(f)) };
}

async function workRoot(events: TranscriptEvent[], topOf: (dir: string) => Promise<string>): Promise<string> {
  const dirs = new Map<string, number>();
  for (const event of events) {
    if (event.t !== "tool") continue;
    for (const [path] of event.summary.matchAll(/\/[\w@.+-]+(?:\/[\w@.+-]+)+/g)) dirs.set(path, (dirs.get(path) ?? 0) + 1);
  }
  const votes = new Map<string, number>();
  for (const [path, count] of [...dirs].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    const top = (await topOf(path)) || (await topOf(dirname(path)));
    if (top) votes.set(top, (votes.get(top) ?? 0) + count);
  }
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

const knownFiles = new Map<string, { at: number; files: Set<string> }>();

export async function loadAgentFiles(run: RunRecord, events: TranscriptEvent[], open: boolean): Promise<AgentFiles> {
  const cwd = run.cwd ?? process.cwd();
  const read = async (args: string[], at: string) => {
    const r = await git(["--no-optional-locks", "-c", "core.quotepath=false", ...args], at).catch(() => undefined);
    return r?.code === 0 ? r.stdout : "";
  };
  const topOf = async (dir: string) => (await read(["rev-parse", "--show-toplevel"], dir)).replace(/\n$/, "");
  const root = (await topOf(cwd)) || (await workRoot(events, topOf));
  if (!root) return agentFiles(run, events, cwd, [], new Set());
  const before = async (ms: number) => (await read(["rev-list", "-1", `--before=${Math.floor(ms / 1000)}`, "HEAD"], root)).trim();
  const started = Date.parse(run.startedAt);
  const base = await before(started);
  const until = open ? undefined : await before(started + run.durationMs);
  const range = until ? [base, until] : [base];
  const cached = knownFiles.get(root);
  const known = cached && Date.now() - cached.at < 15_000 ? cached.files : new Set((await read(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], root)).split("\0").filter(Boolean));
  if (known !== cached?.files) knownFiles.set(root, { at: Date.now(), files: known });
  const [stat, names, created] = await Promise.all([
    base ? read(["diff", "--numstat", "--no-renames", "-z", ...range, "--"], root) : "",
    base ? read(["diff", "--name-status", "--no-renames", "-z", ...range, "--"], root) : "",
    open ? read(["ls-files", "--others", "--exclude-standard", "-z"], root) : "",
  ]);
  const status = names.split("\0");
  const kinds = new Map(status.flatMap((s, i) => (i % 2 === 0 && status[i + 1] ? [[status[i + 1], s] as const] : [])));
  const changed: AgentFile[] = stat.split("\0").filter(Boolean).map((line) => {
    const [added, removed, path] = line.split("\t");
    const kind = kinds.get(path) === "A" ? "new" : kinds.get(path) === "D" ? "deleted" : "changed";
    return { path, kind, ...(added === "-" ? {} : { added: Number(added), removed: Number(removed) }) };
  });
  for (const path of created.split("\0").filter(Boolean)) changed.push({ path, kind: "new" });
  return agentFiles(run, events, root, changed, known);
}
