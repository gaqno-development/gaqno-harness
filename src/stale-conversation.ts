import type { RunRecord } from "./types.js";

const CACHE_TTL_MS = 60 * 60_000;

export function isStale(last: Pick<RunRecord, "provider" | "startedAt" | "durationMs" | "updatedAt">, now: number): boolean {
  if (last.provider !== "claude-code") return false;
  const ended = Math.max(Date.parse(last.startedAt) + last.durationMs, Date.parse(last.updatedAt ?? last.startedAt));
  return now - ended > CACHE_TTL_MS;
}
