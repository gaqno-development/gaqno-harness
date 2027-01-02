import { promptLine, renderAttention } from "./attention.js";
import { renderBoardView } from "./board-view.js";
import { renderEpicDetail } from "./detail-view.js";
import { renderIdeas } from "./ideas-view.js";
import { renderLogs } from "./logs-view.js";
import { renderAgentsView } from "./agents-view.js";
import { renderMcpView } from "./mcp-view.js";
import { renderRevisor } from "./revisor-view.js";
import { renderPanel } from "./panels.js";
import { renderSession } from "./session-view.js";
import type { TuiData, TuiState } from "./state.js";

/** A tela da view atual; pergunta ou aviso aberto ocupa a última linha, no lugar dos atalhos. */
export function renderTui(data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): string {
  const view = renderView(data, state, now, width, height);
  const prompt = promptLine(state);
  return prompt ? [...view.split("\n").slice(0, -1), prompt].join("\n") : view;
}

function renderView(data: TuiData, state: TuiState, now: number, width: number, height: number): string {
  const panel = renderPanel(data, state, now, width, height);
  if (panel !== undefined) return panel;
  if (state.view === "session") return renderSession(data, state, now, width, Number.isFinite(height) ? height : 40);
  if (state.view === "ideias") return renderIdeas(data, state, now, width, height);
  if (state.view === "logs") return renderLogs(data, state, now, width, height);
  if (state.view === "revisor") return renderRevisor(data, state, now, width, height);
  if (state.view === "agentes") return renderAgentsView(data, state, now, width, height);
  if (state.view === "mcp") return renderMcpView(data, state, now, width, height);
  if (state.view === "attention") return renderAttention(data, state, now, width, height);
  if (state.view === "detail" && state.detailKey) return renderEpicDetail(data, state, now, width, height);
  return renderBoardView(data, state, now, width, height);
}
