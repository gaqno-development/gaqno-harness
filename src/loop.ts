import { agentEnv } from "./secrets.js";
import { spawn } from "node:child_process";
import { assemblePrompt, buildBrief } from "./brief.js";
import type { HarnessRun, HarnessState } from "./contract.js";
import { parsePlan, plannerPrompt } from "./plan.js";
import { TraceStore } from "./trace.js";
import type { Provider } from "./types.js";

/**
 * Control Plane do Harness v2: o loop de estados
 * queued → planning → running → verifying → waiting_approval → done|failed
 * com circuit breakers (maxAttempts, budgetTokens), retry com o erro da
 * verificação realimentado, Approval Gate humano e Committer
 * idempotente. O Verifier roda comandos de verdade (teste/lint) —
 * nunca confia só no texto do modelo.
 */
export interface WorkDeps {
  planner: Provider;
  executor: Provider;
  agentPrompt: string;
  skills: string[];
  store: TraceStore;
  cwd: string;
  verifyCommands: string[];
  runVerify: (command: string, cwd: string) => Promise<{ code: number; output: string }>;
  approve: (run: HarnessRun) => Promise<{ decision: "approve" | "reject"; commitMessage?: string }>;
  commit: (run: HarnessRun, store: TraceStore) => Promise<string[]>;
  context?: string;
}

export const defaultVerifyRunner = (command: string, cwd: string): Promise<{ code: number; output: string }> =>
  new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, env: agentEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", () => resolve({ code: 1, output }));
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });

async function transition(run: HarnessRun, store: TraceStore, state: HarnessState, detail: string): Promise<void> {
  run.state = state;
  await store.save(run);
  await store.emit({ runId: run.runId, type: "state", detail: `${state} · ${detail}` });
}

function checkBudget(run: HarnessRun): string | null {
  if (run.budgetTokens > 0 && run.usedTokens > run.budgetTokens) {
    return `orçamento estourado: ${run.usedTokens} > ${run.budgetTokens} tokens`;
  }
  return null;
}

export async function runWork(
  input: { itemKey: string; title: string; maxAttempts?: number; budgetTokens?: number },
  deps: WorkDeps,
): Promise<HarnessRun> {
  const run: HarnessRun = {
    runId: `${new Date().toISOString().replace(/[:.]/g, "-")}-${input.itemKey.replace(/[^\w-]/g, "_")}`,
    itemKey: input.itemKey,
    title: input.title,
    state: "queued",
    attempt: 0,
    maxAttempts: input.maxAttempts ?? 3,
    budgetTokens: input.budgetTokens ?? 0,
    usedTokens: 0,
    usedCostUsd: 0,
    steps: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const { store } = deps;
  await store.save(run);
  await store.emit({ runId: run.runId, type: "state", detail: "queued · run criado" });

  // 1–2. Context Loader (contexto injetado pelo chamador) + Planner
  await transition(run, store, "planning", "gerando o plano");
  const planned = await deps.planner.run({ prompt: plannerPrompt(input.itemKey, input.title, deps.context ?? ""), cwd: deps.cwd });
  run.usedTokens += planned.tokensUsed ?? 0;
  run.usedCostUsd += planned.costUsd ?? 0;
  run.plan = parsePlan(planned.text, input.title);
  run.steps = run.plan.tasks.map((t) => ({ id: t.id, tool: "provider-run", input: { title: t.title, acceptance: t.acceptance }, status: "pending" }));
  await store.save(run);
  await store.emit({ runId: run.runId, type: "note", detail: `plano com ${run.plan.tasks.length} tarefa(s)` });
  const budgetHit = checkBudget(run);
  if (budgetHit) return fail(run, store, budgetHit);

  // 3. Runner + Verifier, com retry realimentado até maxAttempts
  let feedback = "";
  for (run.attempt = 1; run.attempt <= run.maxAttempts; run.attempt++) {
    await transition(run, store, "running", `tentativa ${run.attempt}/${run.maxAttempts}`);
    for (const step of run.steps) {
      const task = run.plan.tasks.find((t) => t.id === step.id)!;
      const started = Date.now();
      const brief = buildBrief(`${task.title}\n\nCritérios de aceite:\n${task.acceptance.map((a) => `- ${a}`).join("\n")}${feedback ? `\n\nA tentativa anterior FALHOU na verificação:\n${feedback}\nCorrija o que a verificação apontou.` : ""}`);
      const result = await deps.executor.run({ prompt: assemblePrompt(deps.agentPrompt, deps.skills, brief), cwd: deps.cwd });
      run.usedTokens += result.tokensUsed ?? 0;
      run.usedCostUsd += result.costUsd ?? 0;
      step.status = result.exitCode === 0 ? "ok" : "error";
      step.output = result.text.slice(0, 4000);
      if (result.thinking) step.thinking = result.thinking.slice(0, 4000);
      step.durationMs = Date.now() - started;
      await store.save(run);
      await store.emit({ runId: run.runId, type: "step", detail: `${step.id} ${step.status} em ${step.durationMs}ms` });
      const hit = checkBudget(run);
      if (hit) return fail(run, store, hit);
    }

    await transition(run, store, "verifying", `rodando ${deps.verifyCommands.length} comando(s) de verificação`);
    run.verifyResults = [];
    let allPassed = true;
    for (const command of deps.verifyCommands) {
      const v = await deps.runVerify(command, deps.cwd);
      run.verifyResults.push({ command, code: v.code, outputTail: v.output.slice(-2000) });
      await store.emit({ runId: run.runId, type: "verify", detail: `${command} → exit ${v.code}` });
      if (v.code !== 0) allPassed = false;
    }
    await store.save(run);
    if (allPassed) break;
    feedback = run.verifyResults.filter((v) => v.code !== 0).map((v) => `$ ${v.command} (exit ${v.code})\n${v.outputTail}`).join("\n\n");
    if (run.attempt === run.maxAttempts) return fail(run, store, `verificação falhou em ${run.maxAttempts} tentativa(s)`);
  }

  // 4. Approval Gate (HITL)
  await transition(run, store, "waiting_approval", "aguardando o humano");
  const decision = await deps.approve(run);
  await store.emit({ runId: run.runId, type: "approval", detail: decision.decision });
  if (decision.decision === "reject") return fail(run, store, "rejeitado no Approval Gate");
  if (decision.commitMessage) run.commitMessage = decision.commitMessage;

  // 5. Committer (idempotente via trace)
  const done = await deps.commit(run, store);
  run.diff = done.join(" · ");
  await transition(run, store, "done", run.diff || "concluído sem mutação externa");
  return run;
}

async function fail(run: HarnessRun, store: TraceStore, reason: string): Promise<HarnessRun> {
  await store.emit({ runId: run.runId, type: "breaker", detail: reason });
  await transition(run, store, "failed", reason);
  return run;
}

/** Retoma um run parado no Approval Gate (resume a partir do snapshot). */
export async function resumeApproval(
  runId: string,
  decision: { decision: "approve" | "reject"; commitMessage?: string },
  deps: Pick<WorkDeps, "store" | "commit">,
): Promise<HarnessRun | null> {
  const run = await deps.store.load(runId);
  if (!run || run.state !== "waiting_approval") return null;
  await deps.store.emit({ runId, type: "approval", detail: `${decision.decision} (resume)` });
  if (decision.decision === "reject") {
    await transition(run, deps.store, "failed", "rejeitado no Approval Gate (resume)");
    return run;
  }
  if (decision.commitMessage) run.commitMessage = decision.commitMessage;
  const done = await deps.commit(run, deps.store);
  run.diff = done.join(" · ");
  await transition(run, deps.store, "done", run.diff || "concluído sem mutação externa");
  return run;
}
