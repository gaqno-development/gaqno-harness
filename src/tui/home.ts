import { bold, danger, faint, muted, ok, warn } from "../theme.js";
import { runOutcome, type RunRecord } from "../types.js";
import { deliverySummary, parseVerdict } from "../verdict.js";
import { attentionItems, type AttentionItem } from "./attention.js";
import { fmtAge } from "./format.js";
import type { TuiData } from "./state.js";
import { runTitle } from "./task-title.js";
import { clip, fit, oneLine } from "./text.js";

const DAY_MS = 24 * 60 * 60_000;
const endOf = (r: RunRecord): number => Date.parse(r.updatedAt ?? r.startedAt);
const MARK: Record<AttentionItem["kind"], string> = { permission: "🔑", question: "❓", approval: "✋", stuck: "⚠ ", failure: "✗ ", quota: "⏳" };

/** Uma rodada encerrada em uma linha: quem, onde, há quanto tempo e o que entregou. */
export function resultLine(r: RunRecord, records: RunRecord[], now: number, width: number): string {
  const verdict = r.verdict ?? parseVerdict(r.output);
  const mark = runOutcome(r) !== "ok" ? danger("✗") : verdict === "mudanças" || verdict === "bloqueado" ? warn("!") : ok("✓");
  const said = verdict === "sem veredito" ? "" : `${verdict} · `;
  const summary = oneLine(r.summary ?? deliverySummary(r.output)) || runTitle(r, records);
  return clip(`${mark} ${bold(oneLine(r.agent))} ${muted(`${r.card ?? r.epic ?? "sem épico"} · ${fmtAge(now - endOf(r))} ·`)} ${said}${summary}`, width);
}

/** As rodadas que terminaram por conta própria, a mais nova primeiro. */
export const finishedRuns = (records: RunRecord[], now: number): RunRecord[] =>
  records.filter((r) => r.status !== "running" && runOutcome(r) !== "cancelled" && now - endOf(r) < DAY_MS).sort((a, b) => endOf(b) - endOf(a));

/** A conversa ainda vazia: em vez de uma tela em branco, o que pede a pessoa e o que andou sem ela. */
export function homeLines(data: TuiData, now: number, width: number, height: number): string[] {
  const intro = muted(fit("Converse com o Maestro: ele enxerga os épicos e despacha os agentes.", width));
  const blocks: string[][] = [];
  const attention = attentionItems(data, now);
  if (attention.length) {
    blocks.push([
      `${warn("PEDE A SUA ATENÇÃO")} ${muted(`(${attention.length}) · aba Atenção`)}`,
      ...attention.slice(0, 4).map((i) => clip(`  ${MARK[i.kind]} ${bold((i.epicKey ?? "—").padEnd(11))} ${oneLine(i.title)}`, width)),
    ]);
  }
  // Um por card: o coordenador que terminou cinco rodadas seguidas é uma notícia só.
  const seen = new Set<string>();
  const finished = finishedRuns(data.records, now).filter((r) => {
    const where = r.card ?? r.epic ?? r.id;
    return !seen.has(where) && seen.add(where);
  });
  if (finished.length) blocks.push([bold("TERMINARAM HÁ POUCO"), ...finished.slice(0, 5).map((r) => `  ${resultLine(r, data.records, now, width - 2)}`)]);
  const epic = data.epics?.find((e) => !data.hidden?.includes(e.epic.key))?.epic.key;
  blocks.push([bold("PARA COMEÇAR"), ...["o que precisa de mim agora?", epic ? `qual o próximo passo do ${epic}?` : "quais épicos estão abertos?"].map((q) => faint(fit(`  “${q}”`, width)))]);
  const lines = [intro];
  // Cada bloco entra inteiro ou não entra: a parte de baixo é a que menos importa.
  for (const block of blocks) if (lines.length + 1 + block.length <= height) lines.push("", ...block);
  return lines;
}
