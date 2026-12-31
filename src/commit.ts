import { spawn } from "node:child_process";
import type { HarnessRun } from "./contract.js";
import type { TraceStore } from "./trace.js";
import type { Tracker } from "./tracker.js";

/** Roda o git com a saída capturada; nunca lança (spawn que falha vira code 1). */
export function git(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    try {
      const child = spawn("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
      child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
      child.on("error", (err) => resolve({ code: 1, stdout, stderr: stderr || err.message }));
      child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    } catch (err) {
      resolve({ code: 1, stdout, stderr: (err as Error).message });
    }
  });
}

export const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;

/** O repo inteiro menos o estado do próprio harness, que não é entrega do usuário. */
export const DELIVERY_PATHS = [":/", ":(top,exclude,glob)**/.harness/**"];
const HARNESS_PATHS = ":(top,glob)**/.harness/**";

/** A mensagem que o commit do run vai usar. */
export const commitMessageOf = (run: HarnessRun): string => run.commitMessage ?? `harness(${run.itemKey}): ${run.title}`;

/**
 * Committer do v2: aplica as mutações externas do run aprovado —
 * commit no git (se o repo tiver mudanças) e comentário da entrega
 * no tracker (se o item for uma chave do Jira). Cada mutação usa
 * idempotencyKey runId:stepId gravada no trace: resume/replay NÃO
 * repete mutação já registrada. Git que recusa (hook, índice travado)
 * LANÇA com a saída dele: o run segue em waiting_approval e nada é
 * comentado no tracker.
 */
export async function defaultCommit(
  run: HarnessRun,
  store: TraceStore,
  opts: { cwd: string; tracker?: Tracker | null },
): Promise<string[]> {
  const done: string[] = [];

  const mustGit = async (args: string[]): Promise<string> => {
    const result = await git(args, opts.cwd);
    if (result.code === 0) return result.stdout;
    const refusal = `git ${args[0]} recusado (exit ${result.code})`;
    const output = `${result.stdout}\n${result.stderr}`.trim();
    // O run ainda está em waiting_approval: salvar aqui preserva a mensagem de commit editada no gate.
    await store.save(run);
    await store.emit({ runId: run.runId, type: "note", detail: `${refusal}: ${output}` });
    throw new Error(
      `${refusal}:\n${output}\nO run segue em waiting_approval. Corrija a causa e aprove de novo. Para trocar a mensagem do commit:\n  approve ${run.runId} --message "<mensagem>"`,
    );
  };

  const gitKey = `${run.runId}:git-commit`;
  if (!(await store.alreadyDone(run.runId, gitKey))) {
    const inside = await git(["rev-parse", "--is-inside-work-tree"], opts.cwd);
    if (inside.code === 0 && (await mustGit(["status", "--porcelain", "--", ...DELIVERY_PATHS])).trim()) {
      const message = commitMessageOf(run);
      await mustGit(["add", "-A", "--", ...DELIVERY_PATHS]);
      await mustGit(["reset", "-q", "--", HARNESS_PATHS]);
      await mustGit(["commit", "-m", message]);
      await store.emit({ runId: run.runId, type: "commit", detail: `git commit: ${message}`, idempotencyKey: gitKey });
      done.push("git commit");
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
