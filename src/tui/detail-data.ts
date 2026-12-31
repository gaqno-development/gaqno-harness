import { DELIVERY_PATHS, git } from "../commit.js";
import type { HarnessRun, TraceEvent } from "../contract.js";
import { resumeApproval, type WorkDeps } from "../loop.js";
import type { TraceStore } from "../trace.js";
import type { RunDecision } from "./detail-state.js";

/** O que o commit da aprovação levaria: o diretório de trabalho contra o HEAD, com os arquivos novos. */
export interface WorkDiff {
  cwd: string;
  stat: string[];
  lines: string[];
  error?: string;
}

const MAX_DIFF_LINES = 3_000;
const MAX_NEW_FILES = 30;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const toLines = (text: string) => text.split("\n").filter((line, i, all) => line || i < all.length - 1);

export async function readWorkDiff(cwd: string): Promise<WorkDiff> {
  const top = await git(["rev-parse", "--show-toplevel"], cwd);
  if (top.code !== 0) return { cwd, stat: [], lines: [], error: "este diretório não é um repositório git: aprovar não faz commit" };
  const root = top.stdout.replace(/\n$/, "");
  const run = (args: string[]) => git(["-c", "core.quotepath=false", ...args], root);
  // Repo sem nenhum commit ainda: compara com a árvore vazia.
  const base = (await run(["rev-parse", "--verify", "-q", "HEAD"])).code === 0 ? "HEAD" : EMPTY_TREE;
  const diffArgs = ["diff", "--no-color", "--no-ext-diff", base];
  const [stat, diff, others] = await Promise.all([
    run([...diffArgs, "--stat=100", "--", ...DELIVERY_PATHS]),
    run([...diffArgs, "--", ...DELIVERY_PATHS]),
    run(["ls-files", "--others", "--exclude-standard", "-z", "--", ...DELIVERY_PATHS]),
  ]);
  const failed = [stat, diff, others].find((r) => r.code !== 0);
  if (failed) return { cwd: root, stat: [], lines: [], error: `não deu para ler o diff: ${failed.stderr.trim()}` };

  const created = others.stdout.split("\0").filter(Boolean);
  const lines = toLines(diff.stdout);
  for (const file of created.slice(0, MAX_NEW_FILES)) {
    if (lines.length > MAX_DIFF_LINES) break;
    // --no-index sai com 1 quando há diferença, que aqui é sempre o caso.
    lines.push(...toLines((await run(["diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", file])).stdout));
  }
  const hidden = lines.length - MAX_DIFF_LINES;
  const shown = lines.slice(0, MAX_DIFF_LINES);
  if (hidden > 0 || created.length > MAX_NEW_FILES) shown.push(`… diff cortado aqui: veja o resto com git diff em ${root}`);
  return { cwd: root, stat: [...toLines(stat.stdout), ...created.map((file) => ` ${file} | arquivo novo`)], lines: shown };
}

/** Os eventos do Trace Store dos runs, do mais antigo pro mais recente. */
export async function epicEvents(store: TraceStore, runs: HarnessRun[]): Promise<TraceEvent[]> {
  const events = (await Promise.all(runs.map((r) => store.events(r.runId)))).flat();
  return events.sort((a, b) => a.ts.localeCompare(b.ts));
}

const REASON = "motivo da rejeição: ";
const deciding = new Set<string>();

/** Aprova ou rejeita um run parado no gate. Lança quando não dá; devolve a linha de resultado. */
export async function decideRun(
  request: RunDecision & { commitMessage?: string },
  deps: Pick<WorkDeps, "store" | "commit">,
): Promise<string> {
  const { runId, decision, reason, commitMessage } = request;
  if (deciding.has(runId)) throw new Error(`Já existe uma decisão em andamento para o run ${runId}.`);
  deciding.add(runId);
  try {
    const run = await resumeApproval(runId, { decision, commitMessage }, deps);
    if (!run) throw new Error(`Run ${runId} não está em waiting_approval (ou não existe).`);
    if (decision === "reject" && reason) await deps.store.emit({ runId, type: "approval", detail: `${REASON}${reason}` });
    return `run ${run.runId} → ${run.state}${run.diff ? ` · ${run.diff}` : ""}`;
  } finally {
    deciding.delete(runId);
  }
}

/** O motivo da última rejeição do item que nenhuma entrega aprovada depois dela resolveu. */
export async function lastRejection(store: TraceStore, itemKey: string): Promise<string | undefined> {
  const runs = (await store.list()).filter((r) => r.itemKey === itemKey).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const run of runs) {
    if (run.state === "done") return undefined;
    const event = (await store.events(run.runId)).find((e) => e.type === "approval" && e.detail.startsWith(REASON));
    if (event) return event.detail.slice(REASON.length);
  }
  return undefined;
}
