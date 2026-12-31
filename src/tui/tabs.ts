import { accent, bold, muted, visibleWidth } from "../theme.js";
import { initialScroll } from "./scroll.js";
import type { TuiState } from "./state.js";
import { clip } from "./text.js";

export type InfoView = "memoria" | "agentes";

/** As abas do topo, na ordem em que o Tab anda. */
export const TABS: { view: TuiState["view"]; label: string }[] = [
  { view: "session", label: "Conversa" },
  { view: "board", label: "Épicos" },
  { view: "attention", label: "Atenção" },
  { view: "ideias", label: "Ideias" },
  { view: "memoria", label: "Memória" },
  { view: "agentes", label: "Agentes" },
  { view: "revisor", label: "Revisor" },
  { view: "logs", label: "Logs" },
  { view: "mcp", label: "MCP" },
];

export const isInfoView = (view: TuiState["view"]): view is InfoView => view === "memoria" || view === "agentes";

const tabLabel = (view: TuiState["view"], attention: number) => (tab: (typeof TABS)[number]) => {
  const text = tab.view === "attention" && attention ? `${tab.label} ${attention}` : tab.label;
  return tab.view === view ? accent(bold(`[${text}]`)) : muted(` ${text} `);
};

/** Só as abas, para o cabeçalho que já mostra a marca. */
export const tabList = (view: TuiState["view"], attention = 0): string => TABS.map(tabLabel(view, attention)).join("");

/** A linha do topo: marca e abas, com a atual entre colchetes. Sem largura para todas, fica só a atual. */
export function tabBar(view: TuiState["view"], width: number, attention = 0): string {
  const brand = `${accent("◆")} ${bold("GAQNO HARNESS")}`;
  const label = tabLabel(view, attention);
  const full = `${brand}  ${TABS.map(label).join("")}`;
  if (visibleWidth(full) <= width) return full;
  const short = `${accent("◆")} ${TABS.map(label).join("")}`; // sem o nome, as abas ainda cabem em 80 colunas
  if (visibleWidth(short) <= width) return short;
  const alert = attention && view !== "attention" ? muted(` · Atenção ${attention}`) : "";
  return clip(`${brand} ${TABS.filter((t) => t.view === view).map(label).join("")}${alert}`, width);
}

/** Vai para a aba vizinha (`step` 1 ou -1). O rascunho da conversa fica guardado enquanto outra aba está na tela. */
export function goTab(state: TuiState, step: 1 | -1): TuiState {
  const at = TABS.findIndex((t) => t.view === (state.view === "detail" ? "board" : state.view));
  if (at < 0) return state;
  return openTab(state, TABS[(at + step + TABS.length) % TABS.length].view);
}

export function openTab(state: TuiState, view: TuiState["view"]): TuiState {
  const next: TuiState = { ...state, view, edit: {}, scroll: initialScroll() };
  if (state.view === "session") {
    next.session = { ...state.session, draft: state.input };
    next.input = "";
  }
  if (view === "session") next.input = next.session.draft;
  if (view === "attention") Object.assign(next, { attentionFrom: "board", attentionSelected: 0 });
  return next;
}
