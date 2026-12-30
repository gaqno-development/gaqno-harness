import { describe, expect, it } from "vitest";
import type { HarnessRun } from "../src/contract.js";
import { CircuitBreaker, transition } from "../src/machine.js";

const baseRun = (): HarnessRun => ({
  runId: "r1",
  itemKey: "MTPLK-1",
  title: "teste",
  state: "queued",
  attempt: 0,
  maxAttempts: 3,
  budgetTokens: 0,
  usedTokens: 0,
  usedCostUsd: 0,
  steps: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

describe("transition (a máquina de estados do blueprint)", () => {
  it("segue o caminho queued→planning→running→verifying→waiting_approval→done", () => {
    let run = transition(baseRun(), { type: "START" });
    expect(run.state).toBe("planning");
    run = transition(run, { type: "PLAN_READY", steps: [{ id: "t1", tool: "provider-run", input: {}, status: "pending" }] });
    expect(run.state).toBe("running");
    run = transition(run, { type: "STEP_OK", stepId: "t1", output: "ok", tokensUsed: 40 });
    expect(run.usedTokens).toBe(40);
    expect(run.steps[0].status).toBe("ok");
    run = transition(run, { type: "VERIFY_OK" });
    expect(run.state).toBe("verifying");
    run = transition(run, { type: "APPROVAL_REQ", diff: "diff" });
    expect(run.state).toBe("waiting_approval");
    run = transition(run, { type: "APPROVAL_RES", decision: "approve" });
    expect(run.state).toBe("waiting_approval"); // aprovar registra a decisão; quem fecha é o COMMIT_OK, depois do commit de verdade
    run = transition(run, { type: "COMMIT_OK" });
    expect(run.state).toBe("done");
  });

  it("transição inválida lança erro — estado nunca muda por fora da tabela", () => {
    expect(() => transition(baseRun(), { type: "STEP_OK", stepId: "t1", output: "", tokensUsed: 0 })).toThrow(/Invalid transition/);
    const done = transition(transition(baseRun(), { type: "TRIP", reason: "x" }), { type: "START" });
    expect(done.state).toBe("failed");
    expect(() => transition(done, { type: "START" })).toThrow(/Invalid transition/);
  });

  it("VERIFY_FAIL volta pra running, STEP_ERR marca o passo, TRIP falha com o motivo", () => {
    let run = transition(baseRun(), { type: "START" });
    run = transition(run, { type: "PLAN_READY", steps: [{ id: "t1", tool: "provider-run", input: {}, status: "pending" }] });
    run = transition(run, { type: "STEP_ERR", stepId: "t1", error: "boom", tokensUsed: 5, retryable: true });
    expect(run.steps[0].status).toBe("error");
    expect(run.usedTokens).toBe(5);
    run = transition(run, { type: "VERIFY_OK" });
    run = transition(run, { type: "VERIFY_FAIL", reason: "teste quebrou", retryable: true });
    expect(run.state).toBe("running");
    run = transition(run, { type: "TRIP", reason: "budget" });
    expect(run.state).toBe("failed");
    expect(run.error).toBe("budget");
  });
});

describe("CircuitBreaker", () => {
  const cfg = { maxAttempts: 3, budgetTokens: 0, timeoutMs: 60_000, failureThreshold: 3, cooldownMs: 1_000, baseBackoffMs: 100, maxBackoffMs: 1_000 };
  it("abre no threshold, fecha depois do cooldown, backoff cresce e respeita o teto", () => {
    const breaker = new CircuitBreaker(cfg);
    expect(breaker.canExecute(0)).toBe(true);
    breaker.recordFailure(0);
    breaker.recordFailure(0);
    expect(breaker.recordFailure(0)).toBe(true);
    expect(breaker.canExecute(500)).toBe(false);
    expect(breaker.canExecute(1_500)).toBe(true);
    expect(breaker.backoffMs(1)).toBeGreaterThanOrEqual(100);
    expect(breaker.backoffMs(10)).toBeLessThanOrEqual(1_000);
    breaker.recordSuccess();
    expect(breaker.canExecute(0)).toBe(true);
  });
});
