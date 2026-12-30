import { spawn } from "node:child_process";
import type { HarnessRun } from "./contract.js";
import type { TraceStore } from "./trace.js";
import type { Tracker } from "./tracker.js";

function git(args: string[], cwd: string): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.on("error", () => resolve({ code: 1, stdout }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout }));
  });
}

export const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;

/**
 * Committer do v2: aplica as mutações externas do run aprovado —
 * commit no git (se o repo tiver mudanças) e comentário da entrega
 * no tracker (se o item for uma chave do Jira). Cada mutação usa
 * idempotencyKey runId:stepId gravada no trace: resume/replay NÃO
 * repete mutação já registrada.
 */
export async function defaultCommit(
  run: HarnessRun,
  store: TraceStore,
  opts: { cwd: string; tracker?: Tracker | null },
): Promise<string[]> {
  const done: string[] = [];

  const gitKey = `${run.runId}:git-commit`;
  if (!(await store.alreadyDone(run.runId, gitKey))) {
    const inside = await git(["rev-parse", "--is-inside-work-tree"], opts.cwd);
    const status = inside.code === 0 ? await git(["status", "--porcelain"], opts.cwd) : { code: 1, stdout: "" };
    if (inside.code === 0 && status.stdout.trim()) {
      await git(["add", "-A"], opts.cwd);
      const message = run.commitMessage ?? `harness(${run.itemKey}): ${run.title}`;
      const commit = await git(["commit", "-m", message], opts.cwd);
      if (commit.code === 0) {
        await store.emit({ runId: run.runId, type: "commit", detail: `git commit: ${message}`, idempotencyKey: gitKey });
        done.push("git commit");
      }
    }
  }

  const trackerKey = `${run.runId}:tracker-comment`;
  if (opts.tracker && JIRA_KEY.test(run.itemKey) && !(await store.alreadyDone(run.runId, trackerKey))) {
    const report = [
      `Entrega do gaqno-harness (run ${run.runId})`,
      `Estado: done · tentativas: ${run.attempt}/${run.maxAttempts} · tokens: ${run.usedTokens} · custo US$ ${run.usedCostUsd.toFixed(4)}`,
      ...run.steps.map((s) => `- ${s.id} [${s.status}] ${String((s.input as { title?: string })?.title ?? "")}`),
      ...(run.verifyResults ?? []).map((v) => `- verificação: ${v.command} → exit ${v.code}`),
    ].join("\n");
    await opts.tracker.comment(run.itemKey, report);
    await store.emit({ runId: run.runId, type: "commit", detail: `comentário no tracker (${run.itemKey})`, idempotencyKey: trackerKey });
    done.push("comentário no Jira");
  }

  return done;
}
