import { muted, usageBar } from "./theme.js";
import type { RunRecord } from "./types.js";

/**
 * Consumo por provider na janela rolante de 5 horas — a mesma janela
 * dos limites de sessão dos providers de assinatura. O harness soma o
 * que os runs provam (custo, tokens, tempo); limite só aparece quando
 * o usuário configura um budget — limite inventado, nunca.
 */
export interface ProviderUsage {
  runs: number;
  tokens: number;
  costUsd: number;
  wallMs: number;
}

export const WINDOW_MS = 5 * 60 * 60 * 1000;

export function providerUsage(records: RunRecord[], now: number, windowMs = WINDOW_MS): Map<string, ProviderUsage> {
  const usage = new Map<string, ProviderUsage>();
  for (const record of records) {
    if (Date.parse(record.startedAt) < now - windowMs) continue;
    const entry = usage.get(record.provider) ?? { runs: 0, tokens: 0, costUsd: 0, wallMs: 0 };
    entry.runs += 1;
    entry.tokens += record.tokensUsed ?? 0;
    entry.costUsd += record.costUsd ?? 0;
    entry.wallMs += record.status === "running" ? now - Date.parse(record.startedAt) : record.durationMs;
    usage.set(record.provider, entry);
  }
  return usage;
}

export type Budgets = Record<string, { costUsd?: number; tokens?: number }>;

const fmtTokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(".", ",")}k` : `${n}`);
const fmtWall = (ms: number): string => `${Math.round(ms / 60_000)}min`;

export function renderProviderUsage(usage: Map<string, ProviderUsage>, budgets?: Budgets): string {
  const lines: string[] = [];
  for (const [provider, entry] of [...usage.entries()].sort((a, b) => b[1].costUsd - a[1].costUsd)) {
    let line = `  ${provider} · ${entry.runs} runs · ${fmtTokens(entry.tokens)} tok · $${entry.costUsd.toFixed(2)} · ${fmtWall(entry.wallMs)}`;
    const budget = budgets?.[provider];
    if (budget?.costUsd) line += ` ${muted("de")} limite $${budget.costUsd.toFixed(2)} ${usageBar(entry.costUsd, budget.costUsd)}`;
    else if (budget?.tokens) line += ` ${muted("de")} limite ${fmtTokens(budget.tokens)} tok ${usageBar(entry.tokens, budget.tokens)}`;
    lines.push(line);
  }
  return lines.join("\n");
}
