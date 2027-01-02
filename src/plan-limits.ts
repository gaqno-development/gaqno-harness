import { codexLimitsOf } from "./codex-limits.js";
import { askCodex } from "./codex-server.js";
import { onPath } from "./path.js";
import { spawnCapture } from "./providers.js";
import type { LimitWindowId, PlanLimits } from "./types.js";
import { rememberLimits } from "./usage.js";

const READ_TIMEOUT_MS = 15_000;
const REFRESH_MS = 120_000;
const GO_MODEL = /^opencode-go\//;
const GO_WINDOWS: [string, LimitWindowId][] = [["rolling", "five_hour"], ["weekly", "seven_day"], ["monthly", "month"]];

export function parseOpencodeLimits(text: string, at: number): PlanLimits | undefined {
  const plan = (JSON.parse(text) as { data?: { go?: Record<string, { percent?: number; resetsAt?: number } | undefined> | null } }).data?.go;
  const windows = GO_WINDOWS.flatMap(([name, id]) => {
    const { percent, resetsAt } = plan?.[name] ?? {};
    return typeof percent === "number" && typeof resetsAt === "number" ? [{ id, used: percent / 100, resetsAt }] : [];
  });
  return windows.length ? { at, windows } : undefined;
}

async function readOpencode(): Promise<PlanLimits | undefined> {
  const model = process.env.HARNESS_OPENCODE_MODEL;
  if (model && !GO_MODEL.test(model)) return undefined;
  const { stdout } = await spawnCapture("opencode", ["api", "--standalone", "GET", "/api/experimental/usage/limits"], process.cwd(), READ_TIMEOUT_MS);
  return parseOpencodeLimits(stdout, Date.now());
}

interface LiveWindow {
  usedPercent?: number;
  windowDurationMins?: number;
  resetsAt?: number;
}

async function readCodex(): Promise<PlanLimits | undefined> {
  const { rateLimits } = (await askCodex("account/rateLimits/read", READ_TIMEOUT_MS)) as { rateLimits?: { primary?: LiveWindow; secondary?: LiveWindow } };
  return codexLimitsOf(Date.now(), [rateLimits?.primary, rateLimits?.secondary].map((w) => ({ minutes: w?.windowDurationMins, percent: w?.usedPercent, resetsAt: w?.resetsAt })));
}

export interface LimitSource {
  provider: string;
  read(): Promise<PlanLimits | undefined>;
}

const SOURCES: LimitSource[] = [
  { provider: "codex", read: readCodex },
  { provider: "opencode", read: readOpencode },
];

const measure = async ({ provider, read }: LimitSource): Promise<void> => {
  if (await onPath(provider)) rememberLimits(provider, await read().catch(() => undefined));
};

let reading: Promise<unknown> | undefined;
let readAt = -Infinity;

export function refreshPlanLimits(sources: LimitSource[] = SOURCES): Promise<unknown> {
  if (reading || Date.now() - readAt < REFRESH_MS) return reading ?? Promise.resolve();
  readAt = Date.now();
  reading = Promise.all(sources.map(measure)).finally(() => (reading = undefined));
  return reading;
}
