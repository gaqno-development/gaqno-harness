import type { AgentRow } from "../agent-rows.js";
import { choiceLabel, nextEffort, nextModel, type ModelChoice } from "../model-choice.js";
import { accent, bold, muted, selected as selectedStyle } from "../theme.js";
import { attentionItems } from "./attention.js";
import { dockLines } from "./dock.js";
import { SPINNER } from "./format.js";
import { header } from "./header.js";
import type { TuiData, TuiState } from "./state.js";
import { clip, fit, oneLine, wrapCells, wrapItems } from "./text.js";

/** A troca de modelo ou de esforço pedida por uma tecla. */
export interface ChoiceRequest {
  agent: AgentRow;
  choice: ModelChoice;
}

export interface AgentsKeyResult {
  selected: number;
  request?: ChoiceRequest;
  notice?: string;
}

const clampIndex = (index: number, length: number): number => Math.max(0, Math.min(index, length - 1));
const STEPS: Record<string, number> = { j: 1, "\u001b[B": 1, k: -1, "\u001b[A": -1 };

/** As teclas da aba Agentes; undefined = a tecla não é dela. */
export function applyAgentsKey(rows: AgentRow[], selected: number, key: string): AgentsKeyResult | undefined {
  const at = clampIndex(selected, rows.length);
  if (key in STEPS) return { selected: clampIndex(at + STEPS[key], rows.length) };
  if (key !== "m" && key !== "e") return undefined;
  const agent = rows[at];
  if (!agent) return { selected: at };
  const choice = (key === "m" ? nextModel : nextEffort)(agent.provider, agent.choice);
  if (choice) return { selected: at, request: { agent, choice } };
  return { selected: at, notice: key === "m" ? `Para o ${agent.provider}, digite /model ${agent.name} <modelo>` : `O ${agent.provider} não aceita esforço por aqui` };
}

const stateOf = ({ busy }: AgentRow): string => (busy.length > 1 ? `${busy.length} instâncias` : (busy[0] ?? "livre"));

function details(row: AgentRow): string[] {
  return [
    ...(row.busy.length > 1 ? row.busy : []),
    `${row.done} ok, ${row.failed} falha · US$ ${row.costUsd.toFixed(2)} equivalentes`,
    `regras: ${row.skills.join(", ") || "nenhuma"}`,
    `arquivo: ${row.file}`,
  ];
}

/** A aba Agentes: cada papel com o modelo dele, e o escolhido aberto. */
export function renderAgentsView(data: TuiData, state: TuiState, now: number, fullWidth = 100, height = Infinity): string {
  const width = Math.max(20, fullWidth - 1);
  const rows = data.agents ?? [];
  const at = clampIndex(state.agentSelected, rows.length);
  const lines = [...header("agentes", data, width, height, attentionItems(data, now).length, "", false), clip(`${bold("AGENTES")} ${muted("a troca vale a partir da próxima conversa de cada um")}`, width), ``];
  const hints = wrapItems("↑/↓: escolher · m: trocar o modelo · e: trocar o esforço · Tab: próxima aba · Esc: épicos".split(" · "), width);
  const dock = dockLines(state, SPINNER[state.frame % SPINNER.length], width, hints, Math.max(2, height - lines.length - 3), 4);
  const body: string[] = [];
  let from = 0;
  let to = 0;
  rows.forEach((row, i) => {
    const text = clip(`${i === at ? "❯" : " "} ${bold(fit(oneLine(row.name), 14).padEnd(14))} ${accent(fit(choiceLabel(row.choice), 32).padEnd(32))} ${muted(`${row.provider} · ${oneLine(stateOf(row))}`)}`, width);
    if (i === at) from = body.length;
    body.push(i === at ? selectedStyle(text) : text);
    if (i !== at) return;
    for (const detail of details(row)) for (const line of wrapCells(oneLine(detail), width - 6)) body.push(`     ${muted(line)}`);
    to = body.length;
  });
  if (!rows.length) body.push(muted(clip(data.agents ? "Nenhum agente em harness/agents." : "carregando…", width)));
  const room = Math.max(1, height - lines.length - dock.length);
  const start = to > room ? Math.min(from, to - room) : 0;
  lines.push(...body.slice(start, start + room));
  if (Number.isFinite(height)) while (lines.length + dock.length < height) lines.push(``);
  return [...lines, ...dock].join("\n");
}
