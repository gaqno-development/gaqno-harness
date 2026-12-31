import { renderBoardView } from "./board-view.js";
import { renderEpicDetail } from "./detail-view.js";
import { renderPanel } from "./panels.js";
import type { TuiData, TuiState } from "./state.js";

/** Escolhe a tela pela view do estado. */
export function renderTui(data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): string {
  const panel = renderPanel(data, state, now, width, height);
  if (panel !== undefined) return panel;
  if (state.view === "detail" && state.detailKey) return renderEpicDetail(data, state, now, width, height);
  return renderBoardView(data, state, now, width, height ?? Infinity);
}
