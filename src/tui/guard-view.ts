import type { GuardEntry, GuardAction } from "../guard/log.js";
import { accent, bold, danger, muted, ok, warn } from "../theme.js";
import { runOutcome, type RunRecord } from "../types.js";
import { elapsed } from "./format.js";
import { wrapText } from "./scroll.js";
import type { TuiData } from "./state.js";
import { clip, oneLine } from "./text.js";

export interface GuardData {
  agent?: string;
  missing?: boolean;
  entries: GuardEntry[];
}

const ROUNDS = 5;
const INDENT = "  ";
const ACTION: Record<GuardAction, { label: string; paint: (text: string) => string }> = {
  blocked: { label: "✗ bloqueado", paint: danger },
  denied: { label: "✗ negado", paint: danger },
  allowed: { label: "✓ liberado", paint: ok },
  asked: { label: "? com você", paint: warn },
};

export function guardWarning(guard: GuardData | undefined): string {
  if (!guard || guard.agent) return "";
  return warn(guard.missing ? "⚠ Guardião sem guardiao.json" : "⚠ Guardião desligado");
}

const clock = (iso: string): string => new Date(iso).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
const indented = (text: string, width: number): string[] => wrapText(text.trim(), width - INDENT.length).map((line) => INDENT + line);

function stateLine({ agent }: GuardData, rounds: RunRecord[]): string {
  if (!agent) return `${warn("○ Guardião desligado")} ${muted("· as regras fixas continuam valendo · crie guardiao.json para ligar")}`;
  return rounds.some((run) => run.status === "running") ? `${accent("◐ Julgando agora")} ${muted(`· ${agent}`)}` : `${ok("● De guarda")} ${muted(`· ${agent} · espera o próximo pedido`)}`;
}

function roundLines(run: RunRecord, now: number, width: number): string[] {
  const outcome = runOutcome(run);
  const status = { running: `pensando há ${elapsed(run, now)}`, ok: `em ${elapsed(run, now)}`, failed: "falhou: o pedido ficou com você", cancelled: "cancelado" }[outcome];
  const thinking = run.thinking?.trim();
  const lines = [`${accent("✻")} ${bold(clock(run.startedAt))} ${muted(status)}`];
  if (thinking) lines.push(...indented(thinking, width).map(muted));
  if (run.output.trim()) lines.push(...indented(run.output, width));
  if (lines.length === 1) lines.push(muted(`${INDENT}ainda sem texto`));
  return [...lines, ""];
}

function decisionLines({ at, agent, action, request, reason }: GuardEntry, width: number): string[] {
  const { label, paint } = ACTION[action];
  return [clip(`${muted(clock(at))} ${paint(label.padEnd(11))} ${bold(oneLine(agent))} ${oneLine(request)}`, width), muted(clip(`${" ".repeat(18)}${oneLine(reason)}`, width))];
}

export function guardLines(data: Pick<TuiData, "records" | "guard">, now: number, width: number): string[] {
  const guard = data.guard ?? { entries: [] };
  const rounds = guard.agent ? data.records.filter((run) => run.agent === guard.agent).slice(-ROUNDS).reverse() : [];
  return [
    clip(stateLine(guard, rounds), width),
    "",
    bold("PENSAMENTO"),
    ...(rounds.length ? rounds.flatMap((run) => roundLines(run, now, width)) : [muted("Nenhum julgamento ainda."), ""]),
    bold("DECISÕES"),
    ...(guard.entries.length ? guard.entries.flatMap((entry) => decisionLines(entry, width)) : [muted("Nenhuma decisão registrada ainda.")]),
  ];
}
