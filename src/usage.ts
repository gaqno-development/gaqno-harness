import { accentSoft, danger, muted, sparkline, usageBar, visibleWidth, warn } from "./theme.js";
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

/** A tendência da janela por provider: tokens (ou runs, se ele não reporta token) em faixas, da mais antiga pra atual. */
export function usageSeries(records: RunRecord[], now: number, buckets = 10, windowMs = WINDOW_MS): Map<string, number[]> {
  const usage = providerUsage(records, now, windowMs);
  const series = new Map<string, number[]>();
  for (const record of records) {
    const age = now - Date.parse(record.startedAt);
    if (!(age <= windowMs)) continue;
    const values = series.get(record.provider) ?? new Array<number>(buckets).fill(0);
    const i = Math.min(buckets - 1, Math.floor(((windowMs - age) / windowMs) * buckets));
    values[i] += usage.get(record.provider)!.tokens ? (record.tokensUsed ?? 0) : 1;
    series.set(record.provider, values);
  }
  return series;
}

export type Budgets = Record<string, { costUsd?: number; tokens?: number }>;

const fmtTokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(".", ",")}k` : `${n}`);
const fmtWall = (ms: number): string => `${Math.round(ms / 60_000)}min`;

/** O painel de consumo; o que não cabe em `width` desce pra linha de baixo, entre um valor e outro. */
export function renderProviderUsage(usage: Map<string, ProviderUsage>, budgets?: Budgets, width = Infinity): string {
  const lines: string[] = [];
  for (const [provider, entry] of [...usage.entries()].sort((a, b) => b[1].costUsd - a[1].costUsd)) {
    let line = `  ${provider}`;
    const add = (separator: string, text: string) => {
      if (visibleWidth(line + separator + text) <= width) line += separator + text;
      else {
        lines.push(line);
        line = `    ${text}`;
      }
    };
    for (const text of [`${entry.runs} runs`, `${fmtTokens(entry.tokens)} tok`, `$${entry.costUsd.toFixed(2)}`, fmtWall(entry.wallMs)]) add(" · ", text);
    const budget = budgets?.[provider];
    if (budget?.costUsd) add(` ${muted("de")} `, `limite $${budget.costUsd.toFixed(2)} ${usageBar(entry.costUsd, budget.costUsd)}`);
    else if (budget?.tokens) add(` ${muted("de")} `, `limite ${fmtTokens(budget.tokens)} tok ${usageBar(entry.tokens, budget.tokens)}`);
    lines.push(line);
  }
  return lines.join("\n");
}

/** A linha de sparkbars do masthead. Percentual só com limite configurado; provider que não cabe vira "+N". */
export function renderProviderSparks(records: RunRecord[], now: number, budgets: Budgets | undefined, width: number): string {
  const usage = [...providerUsage(records, now).entries()].sort((a, b) => b[1].costUsd - a[1].costUsd);
  if (!usage.length) return muted("sem consumo de provider nas últimas 5h");
  const series = usageSeries(records, now);
  const cells = usage.map(([provider, entry]) => {
    const amount = entry.tokens ? `${fmtTokens(entry.tokens)} tok` : `${entry.runs} runs`;
    const budget = budgets?.[provider];
    const ratio = budget?.costUsd ? entry.costUsd / budget.costUsd : budget?.tokens ? entry.tokens / budget.tokens : undefined;
    const paint = ratio === undefined || ratio < 0.7 ? muted : ratio < 0.9 ? warn : danger;
    const limit = ratio === undefined ? "" : paint(` · ${Math.round(ratio * 100)}% do limite`);
    return `${provider} ${accentSoft(sparkline(series.get(provider) ?? []))} ${muted(amount)}${limit}`;
  });
  for (let shown = cells.length; shown > 0; shown--) {
    const rest = cells.length - shown;
    const line = [...cells.slice(0, shown), ...(rest ? [muted(`+${rest}`)] : [])].join("   ");
    if (visibleWidth(line) <= width) return line;
  }
  return muted(`${cells.length} providers`);
}
