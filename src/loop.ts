import { agentEnv } from "./secrets.js";
import { spawn } from "node:child_process";
import { assemblePrompt, buildBrief } from "./brief.js";
import type { CircuitBreakerConfig, HarnessEvent, HarnessRun } from "./contract.js";
import { CircuitBreaker, transition as machineTransition } from "./machine.js";
import { parsePlan, plannerPrompt } from "./plan.js";
import { TraceStore } from "./trace.js";
import type { Provider } from "./types.js";

/**
 * Control Plane do Harness v2: o loop de estados
 * queued → planning → running → verifying → waiting_approval → done|failed.
 * Todo estado muda SÓ pela máquina (machine.ts, eventos do blueprint);
 * este arquivo é o wrapper que persiste (TraceStore), emite o trace no
 * formato legível de sempre e roda planner/executor/verifier de verdade.
 * Circuit breakers: orçamento de tokens (TRIP), tentativas do run e
 * retry de passo no lugar com backoff exponencial (CircuitBreaker).
 * O Verifier roda comandos de verdade (teste/lint) — nunca confia
 * só no texto do modelo.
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
  /** Ajuste fino do disjuntor; os defaults estão em DEFAULT_BREAKER. */
  breaker?: Partial<CircuitBreakerConfig>;
  /** Injetável pros testes não esperarem o backoff de verdade. */
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_BREAKER: Omit<CircuitBreakerConfig, "maxAttempts" | "budgetTokens"> = {
  timeoutMs: 30 * 60_000,
  failureThreshold: 3,
  cooldownMs: 30_000,
  baseBackoffMs: 500,
  maxBackoffMs: 8_000,
};

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export const defaultVerifyRunner = (command: string, cwd: string): Promise<{ code: number; output: string }> =>
  new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, env: agentEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", () => resolve({ code: 1, output }));
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });

/** Aplica o evento na máquina, persiste o snapshot e registra o estado no trace (formato de sempre). */
async function apply(run: HarnessRun, store: TraceStore, event: HarnessEvent, detail: string): Promise<HarnessRun> {
  const next = machineTransition(run, event);
  await store.save(next);
  await store.emit({ runId: next.runId, type: "state", detail: `${next.state} · ${detail}` });
  return next;
}

/** Falha terminal: evento do disjuntor + TRIP pra failed, com o motivo no run.error. */
async function trip(run: HarnessRun, store: TraceStore, reason: string): Promise<HarnessRun> {
  await store.emit({ runId: run.runId, type: "breaker", detail: reason });
  return apply(run, store, { type: "TRIP", reason }, reason);
}

function budgetHit(run: HarnessRun): string | null {
  if (run.budgetTokens > 0 && run.usedTokens > run.budgetTokens) {
    return `orçamento estourado: ${run.usedTokens} > ${run.budgetTokens} tokens`;
  }
  return null;
}

export async function runWork(
  input: { itemKey: string; title: string; agent?: string; maxAttempts?: number; budgetTokens?: number },
  deps: WorkDeps,
): Promise<HarnessRun> {
  let run: HarnessRun = {
    runId: `${new Date().toISOString().replace(/[:.]/g, "-")}-${input.itemKey.replace(/[^\w-]/g, "_")}`,
    itemKey: input.itemKey,
    title: input.title,
    ...(input.agent ? { agent: input.agent } : {}),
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
  const sleep = deps.sleep ?? realSleep;
  const breaker = new CircuitBreaker({
    ...DEFAULT_BREAKER,
    maxAttempts: run.maxAttempts,
    budgetTokens: run.budgetTokens,
    ...deps.breaker,
  });
  await store.save(run);
  await store.emit({ runId: run.runId, type: "state", detail: "queued · run criado" });

  // 1–2. Context Loader (contexto injetado pelo chamador) + Planner
  run = await apply(run, store, { type: "START" }, "gerando o plano");
  const planned = await deps.planner.run({ prompt: plannerPrompt(input.itemKey, input.title, deps.context ?? ""), cwd: deps.cwd });
  run.usedTokens += planned.tokensUsed ?? 0;
  run.usedCostUsd += planned.costUsd ?? 0;
  run.plan = parsePlan(planned.text, input.title);
  const steps = run.plan.tasks.map((t) => ({ id: t.id, tool: "provider-run", input: { title: t.title, acceptance: t.acceptance }, status: "pending" as const }));
  run = await apply(run, store, { type: "PLAN_READY", steps }, "plano pronto");
  const plan = run.plan!;
  await store.emit({ runId: run.runId, type: "note", detail: `plano com ${plan.tasks.length} tarefa(s)` });
  const hitAfterPlan = budgetHit(run);
  if (hitAfterPlan) return trip(run, store, hitAfterPlan);

  // 3. Runner + Verifier, com retry realimentado até maxAttempts
  let feedback = "";
  for (run.attempt = 1; run.attempt <= run.maxAttempts; run.attempt++) {
    await store.emit({ runId: run.runId, type: "state", detail: `running · tentativa ${run.attempt}/${run.maxAttempts}` });
    for (const stepRef of run.steps) {
      const task = plan.tasks.find((t) => t.id === stepRef.id)!;
      // Retry do passo NO LUGAR: falha transitória do executor não
      // queima a tentativa inteira do run; o disjuntor dá o backoff.
      for (let stepTry = 1; ; stepTry++) {
        const started = Date.now();
        const brief = buildBrief(`${task.title}\n\nCritérios de aceite:\n${task.acceptance.map((a) => `- ${a}`).join("\n")}${feedback ? `\n\nA tentativa anterior FALHOU na verificação:\n${feedback}\nCorrija o que a verificação apontou.` : ""}`);
        const result = await deps.executor.run({ prompt: assemblePrompt(deps.agentPrompt, deps.skills, brief), cwd: deps.cwd });
        run.usedCostUsd += result.costUsd ?? 0;
        const durationMs = Date.now() - started;
        if (result.exitCode === 0) {
          run = await apply(run, store, { type: "STEP_OK", stepId: stepRef.id, output: result.text.slice(0, 4000), tokensUsed: result.tokensUsed ?? 0 }, `${stepRef.id} ok`);
          breaker.recordSuccess();
        } else {
          run = await apply(run, store, { type: "STEP_ERR", stepId: stepRef.id, error: result.text.slice(0, 4000), tokensUsed: result.tokensUsed ?? 0, retryable: true }, `${stepRef.id} error`);
          breaker.recordFailure(Date.now());
        }
        const step = run.steps.find((s) => s.id === stepRef.id)!;
        if (result.thinking) step.thinking = result.thinking.slice(0, 4000);
        step.durationMs = durationMs;
        await store.save(run);
        await store.emit({ runId: run.runId, type: "step", detail: `${step.id} ${step.status} em ${durationMs}ms` });
        const hit = budgetHit(run);
        if (hit) return trip(run, store, hit);
        if (result.exitCode === 0) break;
        if (stepTry >= run.maxAttempts || !breaker.canExecute(Date.now())) break;
        await sleep(breaker.backoffMs(stepTry));
      }
    }

    run = await apply(run, store, { type: "VERIFY_OK" }, `rodando ${deps.verifyCommands.length} comando(s) de verificação`);
    run.verifyResults = [];
    let allPassed = true;
    for (const command of deps.verifyCommands) {
      const v = await deps.runVerify(command, deps.cwd);
      run.verifyResults.push({ command, code: v.code, outputTail: v.output.slice(-2000) });
      await store.emit({ runId: run.runId, type: "verify", detail: `${command} → exit ${v.code}` });
      if (v.code !== 0) allPassed = false;
    }
    await store.save(run);
    if (allPassed) {
      breaker.recordSuccess();
      break;
    }
    breaker.recordFailure(Date.now());
    feedback = run.verifyResults.filter((v) => v.code !== 0).map((v) => `$ ${v.command} (exit ${v.code})\n${v.outputTail}`).join("\n\n");
    if (run.attempt === run.maxAttempts) return trip(run, store, `verificação falhou em ${run.maxAttempts} tentativa(s)`);
    run = await apply(run, store, { type: "VERIFY_FAIL", reason: "verificação reprovou", retryable: true }, "verificação reprovou — nova tentativa com o erro realimentado");
  }

  // 4. Approval Gate (HITL) — o snapshot fica em waiting_approval
  // ANTES de chamar o approve: se ele adiar (throw), o run espera aqui.
  run = await apply(run, store, { type: "APPROVAL_REQ", diff: run.diff ?? "" }, "aguardando o humano");
  const decision = await deps.approve(run);
  await store.emit({ runId: run.runId, type: "approval", detail: decision.decision });
  if (decision.decision === "reject") {
    await store.emit({ runId: run.runId, type: "breaker", detail: "rejeitado no Approval Gate" });
    return apply(run, store, { type: "APPROVAL_RES", decision: "reject" }, "rejeitado no Approval Gate");
  }
  run = await apply(run, store, { type: "APPROVAL_RES", decision: "approve" }, "aprovado no gate");
  if (decision.commitMessage) run.commitMessage = decision.commitMessage;

  // 5. Committer (idempotente via trace) — COMMIT_OK só depois dele.
  const done = await deps.commit(run, store);
  run.diff = done.join(" · ");
  return apply(run, store, { type: "COMMIT_OK" }, run.diff || "concluído sem mutação externa");
}

/** Retoma um run parado no Approval Gate (resume a partir do snapshot). */
export async function resumeApproval(
  runId: string,
  decision: { decision: "approve" | "reject"; commitMessage?: string },
  deps: Pick<WorkDeps, "store" | "commit">,
): Promise<HarnessRun | null> {
  const loaded = await deps.store.load(runId);
  if (!loaded || loaded.state !== "waiting_approval") return null;
  let run = loaded;
  await deps.store.emit({ runId, type: "approval", detail: `${decision.decision} (resume)` });
  if (decision.decision === "reject") {
    return apply(run, deps.store, { type: "APPROVAL_RES", decision: "reject" }, "rejeitado no Approval Gate (resume)");
  }
  run = await apply(run, deps.store, { type: "APPROVAL_RES", decision: "approve" }, "aprovado no gate (resume)");
  if (decision.commitMessage) run.commitMessage = decision.commitMessage;
  const done = await deps.commit(run, deps.store);
  run.diff = done.join(" · ");
  return apply(run, deps.store, { type: "COMMIT_OK" }, run.diff || "concluído sem mutação externa");
}
