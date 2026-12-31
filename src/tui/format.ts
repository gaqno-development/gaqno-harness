import { danger, fractionalBar, muted, warn } from "../theme.js";
import { STEP_TIMEOUT_MS, type RunRecord } from "../types.js";

export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Barra de progresso suave (precisão de 1/8 de célula). */
export function progressBar(ok: number, total: number, width = 16): string {
  if (total === 0) return "░".repeat(width);
  return fractionalBar((ok / total) * width, width);
}

export const PULSE = ["◐", "◓", "◑", "◒"];

/** Atividade recente: hoje mostra a hora; antes, o dia/mês. */
export function fmtActivity(iso: string, now: number): string {
  const date = new Date(iso);
  const today = new Date(now);
  const sameDay = date.getDate() === today.getDate() && date.getMonth() === today.getMonth() && date.getFullYear() === today.getFullYear();
  return sameDay
    ? date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

export function elapsed(r: RunRecord, now: number): string {
  return fmtDuration(r.status === "running" ? now - Date.parse(r.startedAt) : r.durationMs);
}

/** "há 12min", "há 3h": quanto tempo passou, sem a precisão que ninguém lê. */
export function fmtAge(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 1) return "agora";
  if (min < 60) return `há ${min}min`;
  return min < 48 * 60 ? `há ${Math.floor(min / 60)}h` : `há ${Math.floor(min / 1440)}d`;
}

const QUIET_MS = 2 * 60_000;

/**
 * O sinal de vida do run: há quanto tempo o provider streamou algo.
 * Silêncio de 2 min é só silêncio (ferramenta longa também fica quieta);
 * "empacado" exige passar do tempo da etapa, quando o harness já
 * deveria ter encerrado o agente.
 */
export function heartbeat(r: RunRecord, now: number): { ageMs: number; level: "ok" | "quiet" | "stuck" | "orphan"; stale: boolean } {
  const ageMs = Math.max(0, now - Date.parse(r.updatedAt ?? r.startedAt));
  const silent = r.status === "running" && ageMs > QUIET_MS;
  const overdue = now - Date.parse(r.startedAt) > STEP_TIMEOUT_MS;
  const level = r.status === "running" && r.orphan ? "orphan" : !silent ? "ok" : overdue ? "stuck" : "quiet";
  return { ageMs, level, stale: level !== "ok" };
}

/** O texto pronto do sinal de vida, igual em todas as telas. */
/** "retoma em 42s (2/5)", enquanto a próxima tentativa espera a vez. */
export const retryLabel = (r: RunRecord, now: number): string | undefined => (r.retry && r.retry.at > now ? `retoma em ${fmtDuration(r.retry.at - now)} (${r.retry.n}/${r.retry.max})` : undefined);

export function heartbeatLabel(r: RunRecord, now: number): string {
  const { ageMs, level } = heartbeat(r, now);
  const age = fmtDuration(ageMs);
  if (level === "orphan") return danger("⛔ órfão: o processo dono morreu");
  if (level === "stuck") return danger(`⚠ empacado: sem sinal há ${age} e o tempo da etapa acabou`);
  if (level === "quiet") return warn(`⚠ em silêncio há ${age}`);
  return muted(`sinal há ${age}`);
}
