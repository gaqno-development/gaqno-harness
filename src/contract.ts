export type HarnessState =
  | "queued"
  | "planning"
  | "running"
  | "verifying"
  | "waiting_approval"
  | "done"
  | "failed";

export interface HarnessStep {
  id: string;
  tool: string;
  input: unknown;
  status: "pending" | "ok" | "error";
  output?: unknown;
  thinking?: string;
  durationMs?: number;
}

export interface HarnessRun {
  runId: string;
  itemKey: string;
  title: string;
  agent?: string;
  state: HarnessState;
  attempt: number;
  maxAttempts: number;
  budgetTokens: number;
  usedTokens: number;
  usedCostUsd: number;
  steps: HarnessStep[];
  plan?: { tasks: { id: string; title: string; acceptance: string[] }[] };
  verifyResults?: { command: string; code: number; outputTail: string }[];
  diff?: string;
  commitMessage?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export type ApprovalDecision = "approve" | "reject";

export type HarnessEvent =
  | { type: "START" }
  | { type: "PLAN_READY"; steps: HarnessStep[] }
  | { type: "STEP_OK"; stepId: string; output: unknown; tokensUsed: number }
  | { type: "STEP_ERR"; stepId: string; error: string; tokensUsed: number; retryable?: boolean }
  | { type: "VERIFY_OK" }
  | { type: "VERIFY_FAIL"; reason: string; retryable?: boolean }
  | { type: "APPROVAL_REQ"; diff: string }
  | { type: "APPROVAL_RES"; decision: ApprovalDecision }
  | { type: "COMMIT_OK" }
  | { type: "TRIP"; reason: string };

export interface CircuitBreakerConfig {
  maxAttempts: number;
  budgetTokens: number;
  timeoutMs: number;
  failureThreshold: number;
  cooldownMs: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
}

export interface HarnessTraceEvent {
  ts: string;
  runId: string;
  type: TraceEvent["type"];
  detail: string;
}

export interface TraceEvent {
  ts: string;
  runId: string;
  type: "state" | "step" | "verify" | "approval" | "commit" | "breaker" | "note";
  detail: string;
  idempotencyKey?: string;
}
