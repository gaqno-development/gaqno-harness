import { bold, muted } from "./theme.js";
import type { RunRecord } from "./types.js";

/**
 * Prestígio derivado dos runs — a regra do office: **10 pontos por
 * entrega verificada**. No harness, entrega verificada = run concluído
 * com exit 0. Run rodando ou falho não pontua; nada é editado à mão,
 * o placar é sempre a soma do que os runs provam.
 */
export function prestigeFromRuns(records: RunRecord[]): Map<string, number> {
  const table = new Map<string, number>();
  for (const record of records) {
    if (record.status === "running" || record.exitCode !== 0) continue;
    table.set(record.agent, (table.get(record.agent) ?? 0) + 10);
  }
  return table;
}

export function renderRoster(table: Map<string, number>): string {
  if (!table.size) return "Nenhum ponto ainda — prestígio nasce de entrega verificada (run com exit 0).";
  const rows = [...table.entries()].sort((a, b) => b[1] - a[1]);
  return [`${bold("ROSTER")} ${muted("· 10 pts por entrega verificada")}`, ...rows.map(([agent, pts]) => `  ${bold(agent)} · ${pts} pts`)].join("\n");
}
