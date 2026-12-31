import { promptLine, renderAttention } from "./attention.js";
import { renderBoardView } from "./board-view.js";
import { renderEpicDetail } from "./detail-view.js";
import { renderConsole, renderThinking } from "./panels.js";
import type { TuiData, TuiState } from "./state.js";

/** A tela da view atual; pergunta ou aviso aberto ocupa a última linha, no lugar dos atalhos. */
export function renderTui(data: TuiData, state: TuiState, now: number, width = 100): string {
  const view = renderView(data, state, now, width);
  const prompt = promptLine(state);
  return prompt ? [...view.split("\n").slice(0, -1), prompt].join("\n") : view;
}

function renderView(data: TuiData, state: TuiState, now: number, width: number): string {
  if (state.view === "attention") return renderAttention(data, state, now);
  if (state.view === "console") return renderConsole(state);
  if (state.view === "thinking" && state.detailKey) return renderThinking(data, state, now);
  if (state.view === "detail" && state.detailKey) return renderEpicDetail(data, state, now);
  return renderBoardView(data, state, now, width);
}
