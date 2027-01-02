import { approvalTarget, retryRequest, type AttentionItem } from "./attention.js";
import { slashCommand } from "./complete.js";
import type { Ideia } from "../ideias.js";
import type { Question } from "../questions.js";
import { applyLogsKey, initialLogsUi, type LogsData, type LogsUi } from "./logs-view.js";
import { revisorPulls, type RevisorData } from "./revisor-view.js";
import { followUpMessage, type Pull } from "../revisor.js";
import { orderedIdeias } from "./ideas-view.js";
import type { AgentRow } from "../agent-rows.js";
import { applyAgentsKey, type ChoiceRequest } from "./agents-view.js";
import { goTab, isInfoView, openTab, type InfoView } from "./tabs.js";
import { SORT_KEYS, type SortKey } from "../board.js";
import type { HarnessRun, TraceEvent } from "../contract.js";
import type { EpicProgress } from "../epics.js";
import type { TrackerIssue } from "../tracker.js";
import type { RunRecord } from "../types.js";
import { commitInput, editInput, PASTE_START, recallHistory, type InputEditor } from "./input.js";
import { initialScroll, scrollKey, type ScrollState } from "./scroll.js";
import type { WorkDiff } from "./detail-data.js";
import type { DetailUi } from "./detail-state.js";
import type { SessionsData } from "./session-data.js";
import { applySessionKey, initialSessionState, type SessionKeyContext, type SessionUiState } from "./session-keys.js";

export interface TuiData {
  records: RunRecord[];
  commits: string[];
  epics?: EpicProgress[];
  deliveries?: { value?: import("../deliveries.js").Deliveries; error?: string };
  boards?: import("../boards.js").BoardStatus[];
  tracker?: { at: number; loading: boolean; error?: string };
  unread?: string[];
  v2runs?: HarnessRun[];
  budgets?: import("../usage.js").Budgets;
  detail?: { loading?: boolean; children: TrackerIssue[]; v2runs: HarnessRun[]; diff?: WorkDiff; events?: TraceEvent[] };
  sessions?: SessionsData;
  info?: { memoria: string };
  guard?: import("./guard-view.js").GuardData;
  logs?: LogsData;
  hidden?: string[];
  dismissed?: string[];
  priorities?: Record<string, number>;
  linked?: import("./brand.js").LinkedPlaces;
  revisor?: RevisorData;
  deps?: import("../deps.js").DepStatus[];
  mcp?: import("../mcp.js").McpStatus[];
  agents?: AgentRow[];
  providersOnPath?: string[];
  models?: Record<string, string[]>;
  source?: string;
  mcpUsers?: { agent: string; allow: string[] }[];
  ideias?: Ideia[];
  questions?: Question[];
  waiting?: { id: string; agent: string; epic?: string; card?: string; task: string; why: string }[];
  permissions?: { key: string; runId: string; agent: string; epic?: string; toolName: string; description?: string; since: string }[];
  files?: import("../filetree.js").AgentFiles;
  flow?: import("../flow.js").FlowStage[];
  completion?: import("./complete.js").CompletionSource;
}

export interface ChatEntry {
  role: "user" | "maestro";
  text: string;
}

export interface QueuedTurn {
  text: string;
  shown?: string;
  auto?: boolean;
}

export function enqueueTurn(queue: QueuedTurn[], turn: QueuedTurn): QueuedTurn[] {
  const at = turn.auto ? -1 : queue.findIndex((t) => t.auto);
  return at < 0 ? [...queue, turn] : [...queue.slice(0, at), turn, ...queue.slice(at)];
}

export interface TuiState {
  selected: number;
  selectedKey?: string;
  view: "board" | "detail" | "console" | "thinking" | "attention" | "session" | "ideias" | "revisor" | "logs" | "mcp" | "agentes" | InfoView;
  detailKey?: string;
  detailUi?: DetailUi;
  mode: "nav" | "input" | "thinking" | "command" | "executing";
  input: string;
  edit: Omit<InputEditor, "text" | "history">;
  history: { input: string[]; command: string[] };
  scroll: ScrollState;
  frozen?: { runId: string; text: string };
  chat: ChatEntry[];
  output?: { title: string; lines: string[] };
  sortKey: SortKey;
  sortDir: 1 | -1;
  paused: boolean;
  help: boolean;
  quit: boolean;
  frame: number;
  attentionSelected: number;
  attentionScroll?: { id: string; top: number };
  attentionFrom: Exclude<TuiState["view"], "attention">;
  confirm?: { kind: "quit"; count: number } | { kind: "cancel"; targets: CancelTarget[]; index: number };
  notice?: string;
  session: SessionUiState;
  maestroPending: number;
  replyTo?: Question;
  ideiaSelected: number;
  board?: string;
  logs: LogsUi;
  mcpSelected: number;
  agentSelected: number;
  revisorSelected: number;
  showHidden?: boolean;
  queue: QueuedTurn[];
  consoleFrom?: TuiState["view"];
}

export interface CancelTarget {
  id: string;
  label: string;
}

export interface KeyContext {
  attentionKeys?: (string | undefined)[];
  attentionApprovals?: (string | undefined)[];
  attentionQuestions?: (Question | undefined)[];
  approvals?: AttentionItem[];
  attentionFailures?: (AttentionItem | undefined)[];
  attentionScroll?: { id?: string; scroll: ScrollState };
  ideias?: Ideia[];
  logs?: LogsData;
  mcpCount?: number;
  agents?: AgentRow[];
  providersOnPath?: string[];
  models?: Record<string, string[]>;
  revisor?: RevisorData;
  boards?: string[];
  cancelTargets?: CancelTarget[];
  liveRuns?: number;
  session?: SessionKeyContext;
}

export interface KeyResult {
  state: TuiState;
  refresh: boolean;
  submit?: string;
  command?: string;
  answered?: string;
  modelChoice?: ChoiceRequest;
  ideia?: { index: number; titulo: string; estado: string };
  remeasure?: boolean;
  review?: Pull;
  browse?: string;
  toggleAuto?: boolean;
  hide?: { key: string; hidden: boolean };
  dismiss?: string[];
  connect?: boolean;
  rank?: { key: string; step: 1 | -1 };
  cancel?: string;
  session?: { runId: string; message: string; live?: string };
}

export const initialTuiState = (): TuiState => ({
  selected: 0,
  view: "board",
  mode: "nav",
  input: "",
  edit: {},
  history: { input: [], command: [] },
  scroll: initialScroll(),
  chat: [],
  sortKey: "activity",
  sortDir: -1,
  paused: false,
  help: false,
  quit: false,
  frame: 0,
  attentionSelected: 0,
  attentionFrom: "board",
  session: initialSessionState(),
  maestroPending: 0,
  queue: [],
  ideiaSelected: 0,
  logs: initialLogsUi(),
  mcpSelected: 0,
  agentSelected: 0,
  revisorSelected: 0,
});

export function anchorSelection(state: TuiState, keys: string[]): TuiState {
  const i = state.selectedKey === undefined ? -1 : keys.indexOf(state.selectedKey);
  if (i >= 0) return { ...state, selected: i };
  if (!keys.length) return state;
  const selected = Math.max(0, Math.min(state.selected, keys.length - 1));
  return { ...state, selected, selectedKey: state.selectedKey ?? keys[selected] };
}
export const inputEditor = (state: TuiState): InputEditor => ({ ...state.edit, text: state.input, history: state.history[state.mode === "command" ? "command" : "input"] });

const SS3_TO_CSI: Record<string, string> = {
  "\u001bOA": "\u001b[A",
  "\u001bOB": "\u001b[B",
  "\u001bOC": "\u001b[C",
  "\u001bOD": "\u001b[D",
  "\u001bOH": "\u001b[H",
  "\u001bOF": "\u001b[F",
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
  home: "\u001b[H",
  end: "\u001b[F",
  pageup: "\u001b[5~",
  pagedown: "\u001b[6~",
  delete: "\u001b[3~",
};

export function normalizeKey(sequence: string, key?: { name?: string; ctrl?: boolean }): string {
  if (key?.ctrl && key.name === "c") return "\u0003";
  if (sequence && SS3_TO_CSI[sequence]) return SS3_TO_CSI[sequence];
  if (sequence && sequence.length > 0 && !sequence.startsWith("\u001b")) return sequence;
  if (key?.name && NAME_TO_SEQ[key.name]) return NAME_TO_SEQ[key.name];
  return sequence;
}

export const SHIFT_TAB = "\u001b[Z";

export const chargeMessage = (epic: string): string =>
  `Cobrança do ${epic}: em que pé está cada card aberto, o que está parado e por quê? Se der para avançar, despache o próximo passo agora.`;

export const answerMessage = (question: string, answer: string): string => `${answer}\n(resposta à sua pergunta: ${question})`;

function typeInChat(state: TuiState, input: string): TuiState {
  const chat = openTab(state, "session");
  return { ...chat, input, session: { ...chat.session, focus: "input" } };
}

export function applyKey(state: TuiState, rawKey: string, epicKeys: string[], ctx: KeyContext = {}): KeyResult {
  const key = SS3_TO_CSI[rawKey] ?? rawKey;
  const next: TuiState = { ...anchorSelection(state, epicKeys), chat: [...state.chat], notice: undefined };
  let refresh = false;
  let submit: string | undefined;
  let command: string | undefined;

  const say = (text: string): string | undefined => {
    if (next.maestroPending || next.queue.length) {
      next.queue = enqueueTurn(next.queue, { text });
      next.mode = "nav";
      return undefined;
    }
    next.chat.push({ role: "user", text });
    next.mode = "thinking";
    return text;
  };

  if (key === "\u0003") {
    if (ctx.liveRuns && next.confirm?.kind !== "quit") next.confirm = { kind: "quit", count: ctx.liveRuns };
    else next.quit = true;
    return { state: next, refresh, submit, command };
  }

  if (next.confirm) {
    const asked = next.confirm;
    next.confirm = undefined;
    if (key === "s" && asked.kind === "quit") next.quit = true;
    else if (key === "s" && asked.kind === "cancel") return { state: next, refresh, cancel: asked.targets[asked.index].id };
    else if (key === "x" && asked.kind === "cancel") next.confirm = { ...asked, index: (asked.index + 1) % asked.targets.length };
    return { state: next, refresh };
  }

  if (next.mode === "thinking" || next.mode === "executing") {
    next.mode = "nav";
    if (key === "\u001b" && next.view === "board") return { state: next, refresh };
    if (key === "q") {
      next.notice = "Ainda há resposta a caminho. q de novo sai sem ela.";
      return { state: next, refresh };
    }
  }

  if (next.view === "session" && next.mode === "nav" && !next.help) {
    return applySessionKey(next, key, ctx.session ?? { items: [], total: 0, viewport: 1 }, (s, k) => applyKey(s, k, epicKeys, ctx));
  }

  const typing = next.mode === "input" || next.mode === "command" ? next.mode : undefined;
  const setEditor = ({ text, history, ...edit }: InputEditor) => {
    next.input = text;
    next.edit = edit;
    if (typing) next.history = { ...next.history, [typing]: history };
  };

  if (!typing && (key === PASTE_START || next.edit.paste !== undefined)) {
    const { editor } = editInput(inputEditor(next), key);
    next.edit = editor.paste === undefined ? {} : { paste: editor.paste };
    return { state: next, refresh, submit, command };
  }

  if (typing) {
    const edited = editInput(inputEditor(next), key);
    if (edited.handled) {
      setEditor(edited.editor);
    } else if (key === "\u001b[A") {
      setEditor(recallHistory(inputEditor(next), -1));
    } else if (key === "\r") {
      const { text, editor } = commitInput(inputEditor(next));
      setEditor(editor);
      if (typing === "input") {
        command = slashCommand(text);
        submit = command ? undefined : text || undefined;
        if (command) {
          next.mode = "executing";
          next.consoleFrom = next.view;
        } else if (submit && next.replyTo) {
          const asked = next.replyTo;
          next.replyTo = undefined;
          return { state: next, refresh, submit: say(answerMessage(asked.text, submit)), answered: asked.id };
        } else if (submit) submit = say(submit);
        else next.mode = "nav";
      } else {
        command = text || undefined;
        next.mode = command ? "executing" : "nav";
      }
    } else if (key === "\u001b") {
      next.mode = "nav";
      next.replyTo = undefined;
      next.input = "";
      next.edit = {};
    }
    return { state: next, refresh, submit, command };
  }
  if (next.help || next.view === "console" || next.view === "thinking" || isInfoView(next.view)) {
    const scrollAlias: Record<string, string> = { j: "\u001b[B", k: "\u001b[A" };
    const scrolled = scrollKey(next.scroll, scrollAlias[key] ?? key, !next.help && next.view === "thinking");
    if (scrolled) {
      next.scroll = scrolled;
      return { state: next, refresh, submit, command };
    }
  }

  if (next.help) {
    if (key === "\u001b" || key === "\u001b[D" || key === "\r" || key === "q" || key === "?") {
      next.help = false;
      next.scroll = initialScroll();
    }
    return { state: next, refresh, submit, command };
  }

  if (next.view === "logs") {
    const hit = applyLogsKey(next.logs, key, ctx.logs);
    if (hit) {
      next.logs = hit.ui;
      if (hit.ask) {
        next.notice = "Linha enviada ao Maestro: a resposta aparece na Conversa.";
        submit = say(hit.ask);
      }
      return { state: next, refresh, submit, remeasure: hit.reload };
    }
  }

  if (next.view === "revisor") {
    const pulls = revisorPulls(ctx.revisor);
    const last = Math.max(0, pulls.length - 1);
    const at = Math.min(next.revisorSelected, last);
    const pull = pulls[at];
    if (key === "j" || key === "\u001b[B") next.revisorSelected = Math.min(at + 1, last);
    if (key === "k" || key === "\u001b[A") next.revisorSelected = Math.max(at - 1, 0);
    if (key === "m" && pull) {
      next.notice = "PR enviada ao Maestro: a resposta aparece na Conversa.";
      submit = say(followUpMessage(pull, ctx.revisor?.reviewers ?? []));
      return { state: next, refresh, submit };
    }
    if (key === "v" && pull) {
      if (pull.state === "mesclada" || pull.state === "fechada") next.notice = "Esta PR já foi encerrada: não há o que revisar.";
      else return { state: next, refresh, review: pull };
    }
    if (key === "a") {
      if (!ctx.revisor?.auto) next.notice = "Revisão automática não configurada: veja \"auto\" em revisor.json no README.";
      return { state: next, refresh, toggleAuto: Boolean(ctx.revisor?.auto) };
    }
    if (key === "\r" && pull) return { state: next, refresh, browse: pull.url };
    if (["j", "k", "v", "m", "r", "\r", "\u001b[A", "\u001b[B", "\u001b[C"].includes(key)) return { state: next, refresh, remeasure: key === "r" };
  }

  if (next.view === "agentes") {
    const hit = applyAgentsKey(ctx.agents ?? [], next.agentSelected, key, ctx.providersOnPath, ctx.models);
    if (hit?.type && !next.session.draft) return { state: typeInChat({ ...next, agentSelected: hit.selected }, hit.type), refresh };
    if (hit?.type) return { state: { ...next, agentSelected: hit.selected, notice: `Na Conversa, digite ${hit.type}e escolha o modelo` }, refresh };
    if (hit) return { state: { ...next, agentSelected: hit.selected, notice: hit.notice ?? next.notice }, refresh, modelChoice: hit.request };
  }

  if (next.view === "mcp") {
    const last = Math.max(0, (ctx.mcpCount ?? 0) - 1);
    if (key === "j" || key === "\u001b[B") next.mcpSelected = Math.min(next.mcpSelected + 1, last);
    if (key === "k" || key === "\u001b[A") next.mcpSelected = Math.max(Math.min(next.mcpSelected, last) - 1, 0);
    if (["j", "k", "r", "\r", "\u001b[A", "\u001b[B", "\u001b[C"].includes(key)) return { state: next, refresh, remeasure: key === "r", connect: key === "\r" };
  }

  if (key === "g" && next.view !== "attention") {
    next.attentionFrom = next.view;
    next.attentionSelected = 0;
    next.view = "attention";
    return { state: next, refresh: true };
  }

  if (next.view === "attention") {
    const queue = ctx.attentionKeys ?? [];
    const last = Math.max(0, queue.length - 1);
    const at = Math.min(next.attentionSelected, last);
    if (key === "\u001b" || key === "\u001b[D") {
      next.view = next.attentionFrom;
      return { state: next, refresh: true };
    }
    if (key === "j" || key === "\u001b[B") next.attentionSelected = Math.min(at + 1, last);
    if (key === "k" || key === "\u001b[A") next.attentionSelected = Math.max(at - 1, 0);
    if (next.attentionSelected !== state.attentionSelected) next.attentionScroll = undefined;
    const reading = ctx.attentionScroll;
    if (reading?.id && (key === "\u001b[5~" || key === "\u001b[6~")) {
      next.attentionScroll = { id: reading.id, top: scrollKey(reading.scroll, key, false)?.top ?? 0 };
      return { state: next, refresh };
    }
    const failures = ctx.attentionFailures ?? [];
    const failure = failures[at];
    if (failure && key === "d") return { state: next, refresh, dismiss: [failure.id] };
    if (failure && key === "D") return { state: next, refresh, dismiss: failures.flatMap((f) => f?.id ?? []) };
    if (failure && key === "r") {
      next.notice = "Pedi ao Maestro para refazer: a resposta aparece na Conversa.";
      return { state: next, refresh, submit: say(retryRequest(failure)), dismiss: [failure.id] };
    }
    const question = ctx.attentionQuestions?.[at];
    if (question && (key === "s" || key === "n")) {
      next.notice = `Respondi ${key === "s" ? "sim" : "não"}: ${question.text}`;
      return { state: next, refresh, submit: say(answerMessage(question.text, key === "s" ? "Sim, pode." : "Não.")), answered: question.id };
    }
    if (question && key === "\r") {
      next.replyTo = question;
      next.mode = "input";
      return { state: next, refresh };
    }
    if (key === "\r" || key === "\u001b[C") {
      const epic = queue[at];
      if (epic) {
        next.view = "detail";
        next.detailKey = epic;
        const runId = ctx.attentionApprovals?.[at];
        if (runId) next.detailUi = { key: epic, tab: 2, runId, scroll: 0 };
        return { state: next, refresh: true };
      }
      if (queue.length) next.notice = "Este run não tem épico: não há tela pra abrir.";
      return { state: next, refresh };
    }
  }

  if (next.view === "ideias") {
    const list = orderedIdeias(ctx.ideias);
    const at = Math.min(next.ideiaSelected, Math.max(0, list.length - 1));
    if (key === "j" || key === "\u001b[B") next.ideiaSelected = Math.min(at + 1, Math.max(0, list.length - 1));
    if (key === "k" || key === "\u001b[A") next.ideiaSelected = Math.max(at - 1, 0);
    const estado = ({ s: "aprovada", n: "descartada", f: "feita", u: "nova" } as Record<string, string>)[key];
    const chosen = list[at];
    if (estado) {
      if (!chosen || chosen.ideia.estado === estado) return { state: next, refresh };
      const { titulo, observacao } = chosen.ideia;
      next.notice = `${estado === "nova" ? "Reaberta" : `Marcada como ${estado}`}: ${titulo}`;
      if (estado === "aprovada") submit = say(`Aprovei a ideia "${titulo}" (${observacao}). Diga em que épico ela entra e o próximo passo; despache se já couber.`);
      return { state: next, refresh, submit, ideia: { index: chosen.index, titulo, estado } };
    }
    if (["j", "k", "\u001b[A", "\u001b[B", "\r", "\u001b[C"].includes(key)) return { state: next, refresh };
  }

  if (next.view === "console") {
    if (key === "\u001b" || key === "\u001b[D" || key === "\r" || key === "q") {
      next.view = next.consoleFrom ?? "board";
      next.consoleFrom = undefined;
      next.output = undefined;
      next.scroll = initialScroll();
    }
    return { state: next, refresh, submit, command };
  }

  if (next.view === "thinking") {
    if (key === "\u001b" || key === "\u001b[D") {
      next.view = "detail";
      next.scroll = initialScroll();
      next.frozen = undefined;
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
    const targets = ctx.cancelTargets ?? [];
    if (targets.length) next.confirm = { kind: "cancel", targets, index: 0 };
    else next.notice = `Nenhum run rodando em ${next.detailKey}: nada pra cancelar.`;
    return { state: next, refresh };
  }

  switch (key) {
    case "\t":
    case SHIFT_TAB:
      Object.assign(next, goTab(next, key === "\t" ? 1 : -1));
      refresh = true;
      break;
    case "q":
      if (ctx.liveRuns) next.confirm = { kind: "quit", count: ctx.liveRuns };
      else next.quit = true;
      break;
    case "i":
      next.mode = "input";
      break;
    case ":":
      next.mode = "command";
      break;
    case "/":
      Object.assign(next, openTab(next, "session"));
      next.input ||= "/";
      break;
    case "c": {
      const epic = next.view === "detail" ? next.detailKey : next.view === "board" ? epicKeys[next.selected] : undefined;
      if (!epic) break;
      const message = chargeMessage(epic);
      if (next.queue.some((t) => t.text === message)) next.notice = `A cobrança do ${epic} já está na fila.`;
      else submit = say(message);
      break;
    }
    case "d": {
      const at = next.queue.map((t) => !t.auto).lastIndexOf(true);
      if (at < 0) break;
      next.notice = `Tirei da fila: ${next.queue[at].text}`;
      next.queue = next.queue.filter((_, i) => i !== at);
      break;
    }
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
      } else if (isInfoView(next.view) || next.view === "ideias" || next.view === "revisor" || next.view === "logs" || next.view === "mcp" || next.view === "agentes") next.view = "board";
      break;
    case "s": {
      const i = SORT_KEYS.indexOf(next.sortKey);
      next.sortKey = SORT_KEYS[(i + 1) % SORT_KEYS.length];
      break;
    }
    case "b": {
      if (next.view !== "board" || !ctx.boards?.length) break;
      const all = [undefined, ...ctx.boards];
      next.board = all[(all.indexOf(next.board) + 1) % all.length];
      next.selected = 0;
      next.selectedKey = undefined;
      break;
    }
    case "+":
    case "=":
    case "-": {
      const epic = epicKeys[next.selected];
      if (next.view !== "board" || !epic) break;
      next.selectedKey = epic;
      return { state: next, refresh, rank: { key: epic, step: key === "-" ? -1 : 1 } };
    }
    case "h": {
      const epic = epicKeys[next.selected];
      if (next.view !== "board" || !epic) break;
      next.notice = next.showHidden ? `${epic} voltou para a lista.` : `${epic} saiu da lista; o tracker não mudou. H mostra os ocultos, e h lá devolve.`;
      next.selectedKey = epicKeys[next.selected + 1] ?? epicKeys[next.selected - 1];
      return { state: next, refresh, hide: { key: epic, hidden: !next.showHidden } };
    }
    case "H":
      if (next.view !== "board") break;
      next.showHidden = !next.showHidden;
      next.selected = 0;
      next.selectedKey = undefined;
      break;
    case "S":
      next.sortDir = next.sortDir === 1 ? -1 : 1;
      break;
    case "a":
    case "n": {
      if (next.view !== "board") break;
      const item = approvalTarget(ctx.approvals ?? [], epicKeys[next.selected]);
      if (!item?.run || !item.epicKey) {
        next.notice = "Nenhum run esperando a sua aprovação.";
        break;
      }
      const action = key === "a" ? "approve" : "reject";
      next.view = "detail";
      next.detailKey = item.epicKey;
      next.detailUi = { key: item.epicKey, tab: 2, runId: item.id, scroll: 0, prompt: { action, run: item.run, stage: action === "approve" ? "confirm" : "reason", reason: "" } };
      refresh = true;
      break;
    }
    case "r":
      refresh = true;
      break;
    case "p":
      next.paused = !next.paused;
      break;
    case "?":
      next.help = true;
      next.scroll = initialScroll();
      break;
  }
  return { state: next, refresh, submit, command };
}
