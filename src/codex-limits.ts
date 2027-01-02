import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LimitWindowId, PlanLimits } from "./types.js";

const TAIL_BYTES = 256 * 1024;
const RECENT_DAYS = 8;
const MAX_FILES = 6;
const WINDOW_ID: Record<number, LimitWindowId> = { 300: "five_hour", 10_080: "seven_day", 43_200: "month" };

export interface CodexWindow {
  minutes?: number;
  percent?: number;
  resetsAt?: number;
}

export function codexLimitsOf(at: number, all: CodexWindow[]): PlanLimits | undefined {
  const windows = all.flatMap(({ minutes = 0, percent, resetsAt = 0 }) => {
    const id = WINDOW_ID[minutes];
    return id && typeof percent === "number" && resetsAt > 0 ? [{ id, used: percent / 100, resetsAt: resetsAt * 1000 }] : [];
  });
  return windows.length ? { at, windows } : undefined;
}

export function parseCodexLimits(line: string): PlanLimits | undefined {
  if (!line.includes('"rate_limits"')) return undefined;
  try {
    const event = JSON.parse(line);
    const limits = event?.payload?.rate_limits;
    const at = Date.parse(event?.timestamp);
    if (!limits || !Number.isFinite(at) || (limits.limit_id && limits.limit_id !== "codex")) return undefined;
    return codexLimitsOf(at, [limits.primary, limits.secondary].map((w) => ({ minutes: w?.window_minutes, percent: w?.used_percent, resetsAt: w?.resets_at })));
  } catch {
    return undefined;
  }
}

async function tail(path: string): Promise<string[]> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const length = Math.min(size, TAIL_BYTES);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, size - length);
    return buffer.toString("utf8", 0, bytesRead).split("\n");
  } finally {
    await file.close();
  }
}

export async function readCodexLimits(root = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions")): Promise<PlanLimits | undefined> {
  const sub = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).sort().reverse();
  const days: string[] = [];
  for (const year of await sub(root))
    for (const month of days.length < RECENT_DAYS ? await sub(join(root, year)) : [])
      for (const day of days.length < RECENT_DAYS ? await sub(join(root, year, month)) : []) days.push(join(root, year, month, day));
  const files: { path: string; at: number }[] = [];
  for (const day of days.slice(0, RECENT_DAYS))
    for (const name of await sub(day)) {
      if (!name.endsWith(".jsonl")) continue;
      const path = join(day, name);
      const info = await stat(path).catch(() => undefined);
      if (info) files.push({ path, at: info.mtimeMs });
    }
  let latest: PlanLimits | undefined;
  for (const { path, at } of files.sort((a, b) => b.at - a.at).slice(0, MAX_FILES)) {
    if (latest && latest.at >= at) break;
    for (const line of (await tail(path).catch(() => [])).reverse()) {
      const found = parseCodexLimits(line);
      if (!found) continue;
      if (!latest || found.at > latest.at) latest = found;
      break;
    }
  }
  return latest;
}
