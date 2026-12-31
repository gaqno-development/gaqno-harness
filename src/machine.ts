import type {
  CircuitBreakerConfig,
  HarnessEvent,
  HarnessRun,
  HarnessState,
  HarnessTraceEvent,
} from "./contract.js";

/**
 * A máquina de estados do Control Plane v2 (blueprint do Gabriel):
 * o estado de um run SÓ muda via transition() e a tabela abaixo —
 * transição fora da tabela lança erro, nunca é ignorada.
 * Desvio documentado do blueprint: APPROVAL_RES(approve) fica em
 * waiting_approval; quem fecha o run é o COMMIT_OK, DEPOIS do commit
 * de verdade (uma falha de commit pode dar TRIP pra failed).
 */
const TRANSITIONS: Record<HarnessState, Partial<Record<HarnessEvent["type"], HarnessState>>> = {
  queued: { START: "planning", TRIP: "failed" },
  planning: { PLAN_READY: "running", TRIP: "failed" },
  running: { STEP_OK: "running", STEP_ERR: "running", VERIFY_OK: "verifying", TRIP: "failed" },
  verifying: { VERIFY_FAIL: "running", APPROVAL_REQ: "waiting_approval", TRIP: "failed" },
  waiting_approval: { APPROVAL_RES: "waiting_approval", COMMIT_OK: "done", TRIP: "failed" },
  done: {},
  failed: {},
};

export function transition(
  run: HarnessRun,
  event: HarnessEvent,
  traceSink?: (e: HarnessTraceEvent) => void,
): HarnessRun {
  let next = TRANSITIONS[run.state][event.type];
  if (event.type === "APPROVAL_RES" && event.decision === "reject") next = "failed";
  if (!next) throw new Error(`Invalid transition: ${event.type} in state ${run.state}`);

  const out: HarnessRun = {
    ...run,
    steps: run.steps.map((s) => ({ ...s })),
    state: next,
    updatedAt: new Date().toISOString(),
  };
  switch (event.type) {
    case "PLAN_READY":
      out.steps = event.steps.map((s) => ({ ...s }));
      break;
    case "STEP_OK": {
      const step = out.steps.find((s) => s.id === event.stepId);
      if (step) {
        step.status = "ok";
        step.output = event.output;
      }
      out.usedTokens += event.tokensUsed;
      break;
    }
    case "STEP_ERR": {
      const step = out.steps.find((s) => s.id === event.stepId);
      if (step) {
        step.status = "error";
        step.output = event.error;
      }
      out.usedTokens += event.tokensUsed;
      break;
    }
    case "VERIFY_FAIL":
      // A próxima tentativa reexecuta os passos do zero.
      out.steps = out.steps.map((s) => ({ ...s, status: "pending" }));
      break;
    case "APPROVAL_REQ":
      out.diff = event.diff;
      break;
    case "APPROVAL_RES":
      if (event.decision === "reject") out.error = "rejeitado no Approval Gate";
      break;
    case "TRIP":
      out.error = event.reason;
      break;
  }
  traceSink?.({ ts: out.updatedAt, runId: out.runId, type: "state", detail: `${next} · ${event.type}` });
  return out;
}

/**
 * Disjuntor do loop: abre após failureThreshold falhas seguidas,
 * fica aberto por cooldownMs e fecha no recordSuccess.
 * backoffMs cresce exponencial com jitter, teto em maxBackoffMs.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;

  constructor(private cfg: CircuitBreakerConfig) {}

  canExecute(now: number): boolean {
    if (this.openedAt === null) return true;
    return now - this.openedAt >= this.cfg.cooldownMs;
  }

  /** Retorna true quando ESTA falha abriu o disjuntor. */
  recordFailure(now: number): boolean {
    this.failures++;
    if (this.failures >= this.cfg.failureThreshold) {
      this.openedAt = now;
      return true;
    }
    return false;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openedAt = null;
  }

  backoffMs(attempt: number): number {
    const exp = this.cfg.baseBackoffMs * 2 ** Math.max(0, attempt - 1);
    const jitter = Math.random() * this.cfg.baseBackoffMs;
    return Math.min(this.cfg.maxBackoffMs, exp + jitter);
  }
}
