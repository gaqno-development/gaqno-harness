import { renderBoardView } from "./board-view.js";
import { renderEpicDetail } from "./detail-view.js";
import { renderConsole, renderThinking } from "./panels.js";
import type { TuiData, TuiState } from "./state.js";

/** Escolhe a tela pela view do estado. */
export function renderTui(data: TuiData, state: TuiState, now: number, width = 100, height?: number): string {
  if (state.view === "console") return renderConsole(state);
  if (state.view === "thinking" && state.detailKey) return renderThinking(data, state, now);
  if (state.view === "detail" && state.detailKey) return renderEpicDetail(data, state, now, width, height);
  return renderBoardView(data, state, now, width);
}
