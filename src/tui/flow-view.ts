import { flowNodes, type FlowNode, type FlowStage } from "../flow.js";
import { accent, bold, danger, muted, ok, padEndVisible, visibleWidth, warn } from "../theme.js";
import type { RunRecord } from "../types.js";
import { elapsed, retryLabel, SPINNER } from "./format.js";
import { clip, oneLine } from "./text.js";

const PAINT = { idle: muted, running: accent, ok, failed: danger, cancelled: muted, redo: warn };
const MARK = { idle: "○", running: "◐", ok: "✓", failed: "✗", cancelled: "⊘", redo: "↻" };
const NOTE = { idle: "aguarda", ok: "encerrou", failed: "falhou", cancelled: "cancelado", redo: "refazer" };
const ARROW = " ─▶ ";

/** O diagrama da chamada dos agentes: Maestro e, em ordem, cada agente do fluxo. Sem largura para as caixas, vira uma linha. */
export function flowLines(title: string, runs: RunRecord[], stages: FlowStage[] | undefined, maestroBusy: boolean, now: number, frame: number, width: number, compact = false): string[] {
  const nodes: FlowNode[] = [{ agent: "maestro", state: maestroBusy ? "running" : runs.length ? "ok" : "idle", runs: 0, working: 0 }, ...flowNodes(runs, stages).filter((n) => n.agent !== "maestro")];
  const retry = (n: FlowNode) => (n.state === "failed" && n.last ? retryLabel(n.last, now) : undefined);
  const paintOf = (n: FlowNode) => (retry(n) ? warn : PAINT[n.state]);
  const mark = (n: FlowNode) => paintOf(n)(n.state === "running" ? SPINNER[frame % SPINNER.length] : retry(n) ? "↻" : MARK[n.state]);
  const head = `${bold("FLUXO")} ${muted(title)}`;
  const line = nodes.map((n) => `${mark(n)} ${n.state === "idle" ? muted(oneLine(n.agent)) : oneLine(n.agent)}`).join(muted(ARROW));
  const boxes = nodes.map((n) => {
    const name = `${mark(n)} ${bold(oneLine(n.agent))}${n.runs > 1 ? muted(` ×${n.runs}`) : ""}`;
    const note =
      n.agent === "maestro" ? (maestroBusy ? "decidindo" : runs.length ? "despachou" : "aguarda") : n.working > 1 ? `${n.working} ao mesmo tempo` : n.state === "running" ? `há ${elapsed(n.last!, now)}` : n.state === "idle" ? NOTE.idle : retry(n) ?? `${NOTE[n.state]} · ${elapsed(n.last!, now)}`;
    const inner = Math.max(visibleWidth(name), visibleWidth(note));
    const paint = paintOf(n);
    const row = (text: string) => `${paint("│")} ${padEndVisible(text, inner)} ${paint("│")}`;
    return { stage: n.stage, width: inner + 4, rows: [paint(`╭${"─".repeat(inner + 2)}╮`), row(name), row(muted(note)), paint(`╰${"─".repeat(inner + 2)}╯`)] };
  });
  const total = boxes.reduce((sum, b) => sum + b.width, 0) + ARROW.length * (boxes.length - 1);
  if (compact || total > width) return [head, clip(`  ${line}`, width), ``];
  const rows = [0, 1, 2, 3].map((i) => boxes.map((b) => b.rows[i]).join(i === 1 ? muted(ARROW) : " ".repeat(ARROW.length)));
  // O nome da etapa fica sobre a primeira caixa dela.
  let label = "";
  let at = 0;
  boxes.forEach((b, i) => {
    if (b.stage && b.stage !== boxes[i - 1]?.stage && visibleWidth(label) <= at) label = `${padEndVisible(label, at)}${muted(oneLine(b.stage).toUpperCase())}`;
    at += b.width + ARROW.length;
  });
  return [head, ...(label ? [clip(label, width)] : []), ...rows, ``];
}
