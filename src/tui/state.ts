import { SORT_KEYS, type SortKey } from "../board.js";
import type { HarnessRun } from "../contract.js";
import type { EpicProgress } from "../epics.js";
import type { TrackerIssue } from "../tracker.js";
import type { RunRecord } from "../types.js";

export interface TuiData {
  records: RunRecord[];
  commits: string[];
  epics?: EpicProgress[];
  v2runs?: HarnessRun[];
  budgets?: import("../usage.js").Budgets;
  detail?: { children: TrackerIssue[]; v2runs: HarnessRun[] };
}

export interface ChatEntry {
  role: "user" | "maestro";
  text: string;
}

export interface TuiState {
  /** Posição na lista ordenada; quem manda é `selectedKey`, e a posição só vale quando a chave não está na lista. */
  selected: number;
  selectedKey?: string;
  view: "board" | "detail" | "console" | "thinking";
  detailKey?: string;
  mode: "nav" | "input" | "thinking" | "command" | "executing";
  input: string;
  chat: ChatEntry[];
  output?: { title: string; lines: string[] };
  sortKey: SortKey;
  sortDir: 1 | -1;
  paused: boolean;
  help: boolean;
  quit: boolean;
  frame: number;
}

export const initialTuiState = (): TuiState => ({
  selected: 0,
  view: "board",
  mode: "nav",
  input: "",
  chat: [],
  sortKey: "activity",
  sortDir: -1,
  paused: false,
  help: false,
  quit: false,
  frame: 0,
});

/**
 * Prende a seleção na CHAVE do épico: o board reordena a cada segundo, e o
 * cursor tem que continuar no mesmo épico. Chave ausente não é esquecida (uma
 * recarga pode vir vazia por um tick); até ela voltar, vale a posição.
 */
export function anchorSelection(state: TuiState, keys: string[]): TuiState {
  const i = state.selectedKey === undefined ? -1 : keys.indexOf(state.selectedKey);
  if (i >= 0) return { ...state, selected: i };
  if (!keys.length) return state;
  const selected = Math.max(0, Math.min(state.selected, keys.length - 1));
  return { ...state, selected, selectedKey: state.selectedKey ?? keys[selected] };
}

const SS3_TO_CSI: Record<string, string> = {
  "\u001bOA": "\u001b[A",
  "\u001bOB": "\u001b[B",
  "\u001bOC": "\u001b[C",
  "\u001bOD": "\u001b[D",
};
const NAME_TO_SEQ: Record<string, string> = {
  up: "\u001b[A",
  down: "\u001b[B",
  right: "\u001b[C",
  left: "\u001b[D",
  return: "\r",
  enter: "\r",
  escape: "\u001b",
  backspace: "\u007f",
  space: " ",
};

/**
 * Normaliza a tecla pras sequências canônicas que o applyKey entende.
 * Terminais mandam as setas de três jeitos: CSI (ESC[A), SS3 (ESC OA —
 * modo aplicação, comum no Windows Terminal) ou só o `name` do evento
 * keypress do Node. Sem isso, direcional "não funciona" em metade dos
 * terminais.
 */
export function normalizeKey(sequence: string, key?: { name?: string; ctrl?: boolean }): string {
  if (key?.ctrl && key.name === "c") return "\u0003";
  if (sequence && SS3_TO_CSI[sequence]) return SS3_TO_CSI[sequence];
  if (sequence && sequence.length > 0 && !sequence.startsWith("\u001b")) return sequence;
  if (key?.name && NAME_TO_SEQ[key.name]) return NAME_TO_SEQ[key.name];
  return sequence;
}

/** Redutor puro de teclas: testável sem TTY. `submit` = mensagem pro Maestro; `command` = comando pra executar sem sair da TUI. */
export function applyKey(state: TuiState, rawKey: string, epicKeys: string[]): { state: TuiState; refresh: boolean; submit?: string; command?: string; cancel?: boolean } {
  const key = SS3_TO_CSI[rawKey] ?? rawKey;
  const next: TuiState = { ...anchorSelection(state, epicKeys), chat: [...state.chat] };
  let refresh = false;
  let cancel = false;
  let submit: string | undefined;
  let command: string | undefined;

  if (key === "\u0003") {
    next.quit = true;
    return { state: next, refresh, submit, command };
  }

  if (next.mode === "input" || next.mode === "command") {
    if (key === "\r") {
      const text = next.input.trim();
      if (next.mode === "input") {
        submit = text || undefined;
        if (submit) {
          next.chat.push({ role: "user", text: submit });
          next.mode = "thinking";
        } else next.mode = "nav";
      } else {
        command = text || undefined;
        next.mode = command ? "executing" : "nav";
      }
      next.input = "";
    } else if (key === "\u001b") {
      next.mode = "nav";
      next.input = "";
    } else if (key === "\u007f") {
      next.input = next.input.slice(0, -1);
    } else if (key.length === 1 && key >= " ") {
      next.input += key;
    }
    return { state: next, refresh, submit, command };
  }
  if (next.mode === "thinking" || next.mode === "executing") {
    // Esc devolve a navegação: o trabalho continua em segundo plano e o
    // resultado cai no chat/board quando termina — a TUI nunca é refém
    // de um agente trabalhando.
    if (key === "\u001b") next.mode = "nav";
    return { state: next, refresh, submit, command };
  }

  if (next.view === "console") {
    if (key === "\u001b" || key === "\u001b[D" || key === "\r" || key === "q") {
      next.view = "board";
      next.output = undefined;
    }
    return { state: next, refresh, submit, command };
  }

  if (next.view === "thinking") {
    if (key === "\u001b" || key === "\u001b[D") {
      next.view = "detail";
      refresh = true;
    }
    return { state: next, refresh, submit, command };
  }

  if (next.view === "detail" && key === "t") {
    next.view = "thinking";
    refresh = true;
    return { state: next, refresh, submit, command };
  }

  if (next.view === "detail" && key === "x") {
    cancel = true;
    return { state: next, refresh, submit, command, cancel };
  }

  switch (key) {
    case "q":
      next.quit = true;
      break;
    case "i":
      next.mode = "input";
      break;
    case ":":
      next.mode = "command";
      break;
    case "j":
    case "\u001b[B":
      if (next.view === "board") {
        next.selected = Math.min(next.selected + 1, Math.max(0, epicKeys.length - 1));
        next.selectedKey = epicKeys[next.selected] ?? next.selectedKey;
      }
      break;
    case "k":
    case "\u001b[A":
      if (next.view === "board") {
        next.selected = Math.max(next.selected - 1, 0);
        next.selectedKey = epicKeys[next.selected] ?? next.selectedKey;
      }
      break;
    case "\r":
    case "\u001b[C": {
      const epic = epicKeys[next.selected];
      if (epic && next.view === "board") {
        next.view = "detail";
        next.selectedKey = epic;
        next.detailKey = epic;
        refresh = true;
      }
      break;
    }
    case "\u001b":
    case "\u001b[D":
      if (next.view === "detail") {
        next.view = "board";
        next.detailKey = undefined;
        refresh = true;
      }
      break;
    case "s": {
      const i = SORT_KEYS.indexOf(next.sortKey);
      next.sortKey = SORT_KEYS[(i + 1) % SORT_KEYS.length];
      break;
    }
    case "S":
      next.sortDir = next.sortDir === 1 ? -1 : 1;
      break;
    case "r":
      refresh = true;
      break;
    case "p":
      next.paused = !next.paused;
      break;
    case "?":
      next.help = !next.help;
      break;
  }
  return { state: next, refresh, submit, command };
}
