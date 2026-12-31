import { accentSoft, danger, muted, sparkline, usageBar, visibleWidth, warn } from "./theme.js";
import type { PlanLimits, RunRecord } from "./types.js";

/**
 * Consumo por provider na janela rolante de 5 horas — a mesma janela
 * dos limites de sessão dos providers de assinatura. O harness soma o
 * que os runs provam (custo, tokens, tempo). Barra só existe com limite
 * de verdade: o que o provider informa do plano, ou o budget que o
 * usuário configurou. Limite inventado, nunca.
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

const remembered = new Map<string, PlanLimits>();

/** Guarda a medição de uma chamada que não vira run (a conversa com o Maestro). */
export function rememberLimits(provider: string, limits: PlanLimits | undefined): void {
  if (limits) remembered.set(provider, limits);
}

/** A medição mais recente do plano por provider. Janela que já zerou sai: o percentual dela não vale mais. */
export function latestLimits(records: RunRecord[], now: number): Map<string, PlanLimits> {
  const latest = new Map(remembered);
  for (const { provider, limits } of records) if (limits && limits.at > (latest.get(provider)?.at ?? 0)) latest.set(provider, limits);
  for (const [provider, limits] of latest) {
    const windows = limits.windows.filter((w) => w.resetsAt > now);
    if (windows.length) latest.set(provider, { ...limits, windows });
    else latest.delete(provider);
  }
  return latest;
}

const WINDOW_LABEL = { five_hour: "⏳ 5 h   ", seven_day: "📅 semana" } as const;
const pct = (ratio: number): string => `${Math.round(ratio * 100)}%`;
const paintFor = (ratio: number) => (ratio < 0.7 ? muted : ratio < 0.9 ? warn : danger);
const light = (ratio: number | undefined): string => (ratio === undefined ? "⚪" : ratio < 0.7 ? "🟢" : ratio < 0.9 ? "🟡" : "🔴");
const pad2 = (n: number): string => `${n}`.padStart(2, "0");

/** Hora se zera hoje, data se for outro dia. */
function resetText(at: number, now: number): string {
  const d = new Date(at);
  return d.toDateString() === new Date(now).toDateString() ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
}

function budgetOf(entry: ProviderUsage | undefined, budget: Budgets[string] | undefined): { used: number; total: number; label: string } | undefined {
  if (budget?.costUsd) return { used: entry?.costUsd ?? 0, total: budget.costUsd, label: `$${budget.costUsd.toFixed(2)}` };
  if (budget?.tokens) return { used: entry?.tokens ?? 0, total: budget.tokens, label: `${fmtTokens(budget.tokens)} tok` };
  return undefined;
}

/** O uso do plano numa frase: "semana 91% (zera 05/01)". */
export const limitsText = (plan: PlanLimits | undefined, now: number): string =>
  (plan?.windows ?? []).map((w) => `${w.id === "five_hour" ? "5 h" : "semana"} ${pct(w.used)} (zera ${resetText(w.resetsAt, now)})`).join(" · ");

/** O provider mais apertado primeiro; sem limite conhecido, o mais caro. */
function ranked(usage: Map<string, ProviderUsage>, budgets: Budgets | undefined, limits: Map<string, PlanLimits>) {
  return [...new Set([...usage.keys(), ...limits.keys()])]
    .map((provider) => {
      const entry = usage.get(provider);
      const budget = budgetOf(entry, budgets?.[provider]);
      const plan = limits.get(provider);
      const ratios = [...(plan?.windows.map((w) => w.used) ?? []), ...(budget ? [budget.used / budget.total] : [])];
      return { provider, entry, budget, plan, ratio: ratios.length ? Math.max(...ratios) : undefined };
    })
    .sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1) || (b.entry?.costUsd ?? 0) - (a.entry?.costUsd ?? 0));
}

/** O painel de consumo: semáforo, uma barra por limite conhecido e o gasto da janela. */
export function renderProviderUsage(usage: Map<string, ProviderUsage>, budgets?: Budgets, width = Infinity, limits = new Map<string, PlanLimits>(), now = Date.now()): string {
  const lines: string[] = [];
  const bar = (label: string, ratio: number, suffix = "") => {
    const line = `  ${label} ${usageBar(ratio, 1, 10)} ${paintFor(ratio)(pct(ratio).padStart(4))}`;
    lines.push(suffix && visibleWidth(line) + 1 + suffix.length <= width ? `${line} ${muted(suffix)}` : line);
  };
  for (const { provider, entry, budget, plan, ratio } of ranked(usage, budgets, limits)) {
    const age = plan && Math.floor((now - plan.at) / 60_000);
    const measured = age === undefined ? "" : ` · medido ${age < 1 ? "agora" : age < 60 ? `há ${age}min` : `há ${Math.floor(age / 60)}h`}`;
    const name = `${light(ratio)} ${provider}`;
    lines.push(visibleWidth(name + measured) <= width ? `${name}${muted(measured)}` : name);
    for (const w of plan?.windows ?? []) bar(WINDOW_LABEL[w.id], w.used, `zera ${resetText(w.resetsAt, now)}`);
    if (budget) {
      const label = `🎯 limite ${budget.label}`;
      // O valor do limite não encolhe: em coluna estreita a barra desce.
      if (visibleWidth(label) + 18 <= width) bar(label, budget.used / budget.total);
      else {
        lines.push(`  ${label}`);
        bar("  ", budget.used / budget.total);
      }
    }
    if (!entry) continue;
    let line = `  🚀 ${entry.runs} ${entry.runs === 1 ? "run" : "runs"}`;
    // Coluna estreita perde o que vem por último, em vez de deixar um valor sozinho na linha de baixo.
    for (const text of [`💰 $${entry.costUsd.toFixed(2)}`, `${fmtTokens(entry.tokens)} tok`, fmtWall(entry.wallMs)]) {
      if (visibleWidth(`${line} · ${text}`) > width) break;
      line += ` · ${text}`;
    }
    lines.push(line);
  }
  return lines.join("\n");
}

/** A linha de consumo do masthead. Percentual só com limite conhecido; provider que não cabe vira "+N". */
export function renderProviderSparks(records: RunRecord[], now: number, budgets: Budgets | undefined, width: number): string {
  const rows = ranked(providerUsage(records, now), budgets, latestLimits(records, now));
  if (!rows.length) return muted("sem consumo de provider nas últimas 5h");
  const series = usageSeries(records, now);
  const cells = rows.map(({ provider, entry, budget, plan }) => {
    const parts: string[] = [];
    if (entry) parts.push(`${accentSoft(sparkline(series.get(provider) ?? []))} ${muted(entry.tokens ? `${fmtTokens(entry.tokens)} tok` : `${entry.runs} runs`)}`);
    for (const w of plan?.windows ?? []) parts.push(`${w.id === "five_hour" ? "⏳ 5 h" : "📅 semana"} ${usageBar(w.used, 1, 6)} ${paintFor(w.used)(pct(w.used))}`);
    if (budget) parts.push(paintFor(budget.used / budget.total)(`${pct(budget.used / budget.total)} do limite`));
    return `${provider} ${parts.join(muted(" · "))}`;
  });
  for (let shown = cells.length; shown > 0; shown--) {
    const rest = cells.length - shown;
    const line = [...cells.slice(0, shown), ...(rest ? [muted(`+${rest}`)] : [])].join("   ");
    if (visibleWidth(line) <= width) return line;
  }
  return muted(`${cells.length} providers`);
}
