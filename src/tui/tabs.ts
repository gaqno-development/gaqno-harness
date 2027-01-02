import { brandMark, brandTitle } from "./brand.js";
import { accent, bold, muted, visibleWidth } from "../theme.js";
import { initialScroll } from "./scroll.js";
import type { TuiState } from "./state.js";
import { clip } from "./text.js";

export type InfoView = "memoria" | "guardiao";

const INFO_VIEWS: ReadonlySet<string> = new Set<InfoView>(["memoria", "guardiao"]);

export const TABS: { view: TuiState["view"]; label: string }[] = [
  { view: "session", label: "Conversa" },
  { view: "board", label: "Épicos" },
  { view: "attention", label: "Atenção" },
  { view: "ideias", label: "Ideias" },
  { view: "memoria", label: "Memória" },
  { view: "agentes", label: "Agentes" },
  { view: "guardiao", label: "Guardião" },
  { view: "revisor", label: "Revisor" },
  { view: "logs", label: "Logs" },
  { view: "mcp", label: "MCP" },
];

export const isInfoView = (view: TuiState["view"]): view is InfoView => INFO_VIEWS.has(view);

const tabLabel = (view: TuiState["view"], attention: number, pad = " ") => (tab: (typeof TABS)[number]) => {
  const text = tab.view === "attention" && attention ? `${tab.label} ${attention}` : tab.label;
  return tab.view === view ? accent(bold(`[${text}]`)) : muted(pad + text + pad);
};

export const tabList = (view: TuiState["view"], attention = 0): string => TABS.map(tabLabel(view, attention)).join("");

export function tabBar(view: TuiState["view"], width: number, attention = 0): string {
  const brand = brandTitle();
  const label = tabLabel(view, attention);
  const full = `${brand}  ${TABS.map(label).join("")}`;
  if (visibleWidth(full) <= width) return full;
  const short = `${brandMark()} ${TABS.map(label).join("")}`;
  if (visibleWidth(short) <= width) return short;
  const tight = `${brandMark()} ${TABS.map(tabLabel(view, attention, "")).join(" ")}`;
  if (visibleWidth(tight) <= width) return tight;
  const alert = attention && view !== "attention" ? muted(` · Atenção ${attention}`) : "";
  return clip(`${brand} ${TABS.filter((t) => t.view === view).map(label).join("")}${alert}`, width);
}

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
