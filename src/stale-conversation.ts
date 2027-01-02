import type { RunRecord } from "./types.js";

/** Por quanto tempo o Claude Code guarda a conversa em cache. Depois disso, retomá-la reescreve tudo o que já foi dito. */
const CACHE_TTL_MS = 60 * 60_000;

/** A conversa saiu do cache: retomar custa mais do que recomeçar com um resumo. */
export function isStale(last: Pick<RunRecord, "provider" | "startedAt" | "durationMs" | "updatedAt">, now: number): boolean {
  if (last.provider !== "claude-code") return false;
  const ended = Math.max(Date.parse(last.startedAt) + last.durationMs, Date.parse(last.updatedAt ?? last.startedAt));
  return now - ended > CACHE_TTL_MS;
}
