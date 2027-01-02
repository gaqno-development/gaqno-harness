import type { TranscriptEvent } from "./transcript.js";
import type { Verdict } from "./verdict.js";

export const STEP_TIMEOUT_MS = 30 * 60_000;
export const TIMED_OUT_EXIT = 124;

export interface ProcessRef {
  pid: number;
  start: string;
}

export type LimitWindowId = "five_hour" | "seven_day" | "month";

export interface PlanLimits {
  at: number;
  windows: { id: LimitWindowId; used: number; resetsAt: number }[];
}

export interface Reach {
  network: boolean;
  folders: string[];
}

export interface ProviderRunInput {
  prompt: string;
  model?: string;
  effort?: string;
  cwd: string;
  pluginDirs?: string[];
  mcp?: import("./mcp.js").McpAccess;
  timeoutMs?: number;
  onProgress?: (partial: { text?: string; thinking?: string; activity?: string; sessionId?: string; limits?: PlanLimits }) => void | Promise<void>;
  onEvents?: (events: TranscriptEvent[]) => void;
  resume?: string;
  onChild?: (kill: () => void, child?: ProcessRef) => void;
  takeover?: boolean;
  toolless?: boolean;
  reach?: Reach;
  live?: import("./live.js").LiveContext;
}

export interface ProviderRunResult {
  text: string;
  thinking?: string;
  activity?: string;
  exitCode: number;
  durationMs: number;
  costUsd?: number;
  tokensUsed?: number;
  limits?: PlanLimits;
  sessionId?: string;
  cpuMs?: number;
  peakMemMb?: number;
}

export interface Provider {
  id: string;
  resumable?: boolean;
  handsOn?: boolean;
  available(model?: string): Promise<{ ok: boolean; detail: string }>;
  run(input: ProviderRunInput): Promise<ProviderRunResult>;
}

export interface AgentDef {
  name: string;
  provider: string;
  model?: string;
  effort?: string;
  skills: string[];
  plugins?: string[];
  mcp?: string[];
  readOnly?: boolean;
  toolless?: boolean;
  reach?: Reach;
  prompt: string;
  file: string;
}

export interface RunRecord {
  id: string;
  agent: string;
  provider: string;
  model?: string;
  effort?: string;
  mode: "run" | "dispatch" | "improve";
  epic?: string;
  card?: string;
  status?: "running" | "done" | "cancelled";
  cancelled?: boolean;
  pid?: number;
  pidStart?: string;
  child?: ProcessRef;
  orphan?: boolean;
  task: string;
  sessionId?: string;
  interrupted?: boolean;
  resumer?: { pid: number; start: string };
  retry?: { at: number; n: number; max: number };
  takeover?: boolean;
  continues?: string;
  cwd?: string;
  startedAt: string;
  updatedAt?: string;
  durationMs: number;
  exitCode: number;
  costUsd?: number;
  sessionCostUsd?: number;
  tokensUsed?: number;
  limits?: PlanLimits;
  thinking?: string;
  activity?: string;
  cpuMs?: number;
  peakMemMb?: number;
  output: string;
  verdict?: Verdict;
  summary?: string;
}

export type RunOutcome = "running" | "ok" | "failed" | "cancelled";

export function runOutcome(r: RunRecord): RunOutcome {
  if (r.status === "running") return "running";
  if (r.status === "cancelled" || r.cancelled) return "cancelled";
  return r.exitCode === 0 ? "ok" : "failed";
}
