import type { HarnessRun } from "../contract.js";
import { PASTE_START } from "./input.js";
import type { TuiData, TuiState } from "./state.js";

export type DetailTab = 1 | 2 | 3;

/** A decisão que o humano confirmou no Approval Gate da aba [2]. */
export interface RunDecision {
  runId: string;
  decision: "approve" | "reject";
  reason?: string;
}

/** O estado das abas do épico `key`. */
export interface DetailUi {
  key: string;
  tab: DetailTab;
  /** O run escolhido na aba [2], por id: a lista muda sozinha a cada recarga. */
  runId?: string;
  /** Linhas roladas: a partir do topo nas abas [1] e [2], a partir do fim na [3]. */
  scroll: number;
  prompt?: { action: "approve" | "reject"; run: HarnessRun; stage: "reason" | "confirm"; reason: string };
  /** Run com a decisão em andamento (o commit pode demorar nos hooks). */
  busy?: string;
  notice?: string;
}

/** As abas do épico aberto; épico diferente do guardado começa do zero, na árvore. */
export function detailUi(state: TuiState): DetailUi {
  const key = state.detailKey ?? "";
  return state.detailUi?.key === key ? state.detailUi : { key, tab: 1, scroll: 0 };
}

export function waitingRuns(data: TuiData): HarnessRun[] {
  return (data.detail?.v2runs ?? []).filter((r) => r.state === "waiting_approval");
}

export function selectedRun(ui: DetailUi, waiting: HarnessRun[]): HarnessRun | undefined {
  return waiting.find((r) => r.runId === ui.runId) ?? waiting[0];
}

const UP = "\u001b[A";
const DOWN = "\u001b[B";
const PAGE_UP = "\u001b[5~";
const PAGE_DOWN = "\u001b[6~";

/**
 * As teclas próprias do detalhe, antes do applyKey. Redutor puro;
 * null = tecla que não é do detalhe (o applyKey trata). Com um prompt
 * aberto, só Ctrl+C escapa daqui.
 */
export function applyDetailKey(
  state: TuiState,
  key: string,
  data: TuiData,
  scroll: { max: number; page: number },
): { state: TuiState; decide?: RunDecision } | null {
  if (state.view !== "detail" || !state.detailKey || state.mode !== "nav" || key === "\u0003") return null;
  // Ajuda ou pergunta por cima, ou texto colado: um "as" colado não pode aprovar um commit.
  if (state.help || state.confirm || key === PASTE_START || state.edit.paste !== undefined) return null;
  const ui = detailUi(state);
  const set = (patch: Partial<DetailUi>) => ({ state: { ...state, detailUi: { ...ui, ...patch } } });

  if (ui.prompt) {
    const { prompt } = ui;
    if (key === "\u001b") return set({ prompt: undefined });
    if (prompt.stage === "reason") {
      if (key === "\r") return prompt.reason.trim() ? set({ prompt: { ...prompt, stage: "confirm" } }) : set({});
      if (key === "\u007f") return set({ prompt: { ...prompt, reason: [...prompt.reason].slice(0, -1).join("") } });
      if ([...key].length === 1 && key >= " ") return set({ prompt: { ...prompt, reason: prompt.reason + key } });
      return set({});
    }
    if (key !== "s") return set({ prompt: undefined });
    const { runId } = prompt.run;
    const decide: RunDecision =
      prompt.action === "approve" ? { runId, decision: "approve" } : { runId, decision: "reject", reason: prompt.reason.trim() };
    return { ...set({ prompt: undefined, busy: runId, notice: undefined, scroll: 0 }), decide };
  }

  if (key === "1" || key === "2" || key === "3") return set({ tab: Number(key) as DetailTab, scroll: 0, notice: undefined });

  const waiting = ui.tab === 2 ? waitingRuns(data) : [];
  const run = selectedRun(ui, waiting);
  if (run && (key === "a" || key === "r")) {
    if (ui.busy) return set({});
    const action = key === "a" ? "approve" : "reject";
    return set({ runId: run.runId, prompt: { action, run, stage: key === "a" ? "confirm" : "reason", reason: "" } });
  }
  if (run && waiting.length > 1 && (key === UP || key === DOWN)) {
    const next = waiting[waiting.indexOf(run) + (key === UP ? -1 : 1)];
    return next ? set({ runId: next.runId, scroll: 0 }) : set({});
  }

  const steps: Record<string, number> = { [UP]: -1, k: -1, [DOWN]: 1, j: 1, [PAGE_UP]: -scroll.page, [PAGE_DOWN]: scroll.page };
  if (!(key in steps)) return null;
  const delta = ui.tab === 3 ? -steps[key] : steps[key];
  return set({ scroll: Math.max(0, Math.min(scroll.max, Math.min(scroll.max, ui.scroll) + delta)) });
}
