/**
 * Contrato do Harness v2 (blueprint do Gabriel, docs/HARNESS-V2.md):
 * os tipos canônicos do Control Plane. Não mudar sem mudar o blueprint.
 */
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
  /** Thinking do executor neste passo, quando o provider expõe. */
  thinking?: string;
  durationMs?: number;
}

export interface HarnessRun {
  runId: string;
  itemKey: string;
  title: string;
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
  createdAt: string;
  updatedAt: string;
}

export interface TraceEvent {
  ts: string;
  runId: string;
  type: "state" | "step" | "verify" | "approval" | "commit" | "breaker" | "note";
  detail: string;
  idempotencyKey?: string;
}
