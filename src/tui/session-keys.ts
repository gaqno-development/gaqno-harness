import { acceptSuggestion, completionAt, slashCommand, type Completion, type CompletionSource } from "./complete.js";
import type { SessionItem } from "./session-model.js";
import { openItem } from "./session-model.js";
import { commitInput, PASTE_START } from "./input.js";
import { inputEditor, SHIFT_TAB, type KeyResult, type TuiState } from "./state.js";
import { goTab } from "./tabs.js";

export interface SessionUiState {
  open: string;
  focus: "input" | "list";
  cursor: string;
  top?: number;
  notice?: string;
  sending?: string;
  menu?: { index: number; hidden?: number };
  draft: string;
}

export const initialSessionState = (): SessionUiState => ({ open: "main", focus: "input", cursor: "main", draft: "" });

export interface SessionKeyContext {
  items: SessionItem[];
  total: number;
  viewport: number;
  completion?: CompletionSource;
}

const NOT_LOADED: CompletionSource = { files: [], agents: [] };

export function openCompletion(state: TuiState, source: CompletionSource = NOT_LOADED): Completion | undefined {
  if (state.session.focus !== "input" || !state.input || state.edit.paste !== undefined) return undefined;
  const found = completionAt(state.input, state.edit.cursor, source);
  return found && state.session.menu?.hidden !== found.from ? found : undefined;
}

const UP = "\u001b[A";
const DOWN = "\u001b[B";
const RIGHT = "\u001b[C";
const ESC = "\u001b";
const PAGE_UP = "\u001b[5~";
const PAGE_DOWN = "\u001b[6~";
const HOME = new Set(["\u001b[H", "\u001bOH", "\u001b[1~"]);
const END = new Set(["\u001b[F", "\u001bOF", "\u001b[4~"]);

function scroll(ctx: SessionKeyContext, top: number | undefined, delta: number): number | undefined {
  const max = Math.max(0, ctx.total - ctx.viewport);
  const next = Math.max(0, Math.min(top ?? max, max) + delta);
  return next >= max ? undefined : next;
}

export function applySessionKey(state: TuiState, key: string, ctx: SessionKeyContext, edit: (state: TuiState, key: string) => KeyResult): KeyResult {
  const ui: SessionUiState = { ...state.session, notice: undefined };
  const next: TuiState = { ...state, session: ui };
  const done = (): KeyResult => ({ state: next, refresh: false });
  const openSession = (id: string) => {
    if (ui.open !== id) ui.top = undefined;
    ui.open = id;
    ui.cursor = id;
    ui.focus = "input";
  };

  if (key === PASTE_START || state.edit.paste !== undefined) {
    ui.focus = "input";
    const pasted = edit({ ...next, mode: "input" }, key);
    return { ...pasted, state: { ...pasted.state, mode: "nav" } };
  }
  const menu = openCompletion(next, ctx.completion);
  if (menu) {
    const count = menu.items.length;
    const index = Math.min(ui.menu?.index ?? 0, count - 1);
    const typed = [...next.input].slice(menu.from, next.edit.cursor).join("");
    if (key === "\t" || (key === "\r" && typed !== menu.items[index].value.trim())) {
      const accepted = acceptSuggestion(next.input, next.edit.cursor, menu, index);
      next.input = accepted.text;
      next.edit = { cursor: accepted.cursor };
      ui.menu = undefined;
      return done();
    }
    if (key === UP || key === DOWN) {
      ui.menu = { index: (index + (key === UP ? count - 1 : 1)) % count };
      return done();
    }
    if (key === ESC) {
      ui.menu = { index: 0, hidden: menu.from };
      return done();
    }
  }
  if (!next.input) ui.menu = undefined;
  else if (ui.menu?.index) ui.menu = { ...ui.menu, index: 0 };
  const command = key === "\r" ? slashCommand(next.input) : undefined;
  if (command) {
    const { text, history, ...rest } = commitInput(inputEditor(next)).editor;
    return { state: { ...next, input: text, edit: rest, history: { ...next.history, input: history }, mode: "executing", consoleFrom: "session" }, refresh: false, command };
  }
  if (key === "\t" || key === SHIFT_TAB) return { state: goTab(next, key === "\t" ? 1 : -1), refresh: true };
  if (key === PAGE_UP || key === PAGE_DOWN) {
    const page = Math.max(1, ctx.viewport - 1);
    ui.top = scroll(ctx, ui.top, key === PAGE_UP ? -page : page);
    return done();
  }
  if (!next.input && (HOME.has(key) || END.has(key))) {
    ui.top = HOME.has(key) ? scroll(ctx, 0, 0) : undefined;
    return done();
  }

  if (ui.focus === "list") {
    const at = Math.max(0, ctx.items.findIndex((i) => i.id === ui.cursor));
    if (key === UP) {
      if (at === 0) ui.focus = "input";
      else ui.cursor = ctx.items[at - 1].id;
      return done();
    }
    if (key === DOWN) {
      ui.cursor = ctx.items[Math.min(at + 1, ctx.items.length - 1)]?.id ?? "main";
      return done();
    }
    if (key === "\r" || key === RIGHT) {
      openSession(ctx.items[at]?.id ?? "main");
      return done();
    }
    const run = ctx.items[at];
    if (key === "x" && run?.kind === "run" && run.status === "running" && run.last) {
      next.confirm = { kind: "cancel", targets: [{ id: run.last.id, label: `${run.name}: ${run.task.split("\n")[0].slice(0, 40)}` }], index: 0 };
      return done();
    }
    ui.focus = "input";
  }

  if (key === ESC && !next.input) {
    openSession("main");
    return done();
  }
  if (key === DOWN && !next.input) {
    ui.focus = "list";
    ui.cursor = openItem(ctx.items, ui.open)?.id ?? "main";
    return done();
  }
  const target = openItem(ctx.items, ui.open);
  if (key === "\r" && target && target.kind !== "main") {
    const message = next.input.trim();
    if (!message) return done();
    if (target.blocked || ui.sending) {
      ui.notice = `não enviado · ${target.blocked ?? "a mensagem anterior ainda está sendo entregue"}`;
      return done();
    }
    const { text, history, ...rest } = commitInput(inputEditor(next)).editor;
    next.input = text;
    next.edit = rest;
    next.history = { ...next.history, input: history };
    ui.top = undefined;
    ui.sending = target.owner;
    return { state: next, refresh: false, session: { runId: target.owner, message, live: target.live } };
  }

  const result = edit({ ...next, mode: "input" }, key);
  if (result.submit) result.state.session = { ...ui, top: undefined };
  result.state.mode = "nav";
  return result;
}
