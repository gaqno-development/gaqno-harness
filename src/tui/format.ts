import { fractionalBar } from "../theme.js";
import type { RunRecord } from "../types.js";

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

/** O sinal de vida do run: há quanto tempo o provider streamou algo. Silêncio longo em run rodando = suspeito de empacado. */
export function heartbeat(r: RunRecord, now: number): { ageMs: number; stale: boolean } {
  const last = Date.parse(r.updatedAt ?? r.startedAt);
  const ageMs = Math.max(0, now - last);
  return { ageMs, stale: r.status === "running" && ageMs > 120_000 };
}
