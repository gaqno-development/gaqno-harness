import { accent, bold, danger, dim, faint, muted, ok, padEndVisible, selected as selectedStyle, visibleWidth, warn } from "../theme.js";
import type { TranscriptEvent } from "../transcript.js";
import { attentionItems } from "./attention.js";
import { fmtDuration, heartbeat, PULSE, SPINNER } from "./format.js";
import { completionLines } from "./complete.js";
import { openCompletion, type SessionKeyContext } from "./session-keys.js";
import { isRunning, openItem, ownerEvents, sessionItems, subagentsOf, tasksOf, type ItemStatus, type SessionItem } from "./session-model.js";
import { inputLines } from "./input.js";
import { markdownLines } from "./markdown.js";
import { inputEditor, type TuiData, type TuiState } from "./state.js";
import { queueLine } from "./dock.js";
import { homeLines } from "./home.js";
import { header, roomyHeader } from "./header.js";
import { tabBar } from "./tabs.js";
import { taskTitle } from "./task-title.js";
import { clip, fit, oneLine, sanitizeTerminal, wrapCells } from "./text.js";

export { sanitizeTerminal, wrapCells } from "./text.js";

const fmtTokens = (n: number): string => `${n >= 1_000 ? `${(n / 1_000).toFixed(1)}k` : n} tokens`;
const metrics = (ms?: number, tokens?: number): string => [ms !== undefined ? fmtDuration(ms) : "", tokens ? fmtTokens(tokens) : ""].filter(Boolean).join(" · ");

const MAX_RESULT_LINES = 3;
const MAX_THINKING_LINES = 12;
const STATUS_WORD: Record<ItemStatus, string> = { idle: "", running: "em execução", done: "concluído", failed: "falhou", cancelled: "cancelado" };

/** Desenha os eventos de um escopo (o run ou um subagente) em linhas já quebradas na largura. */
export function transcriptLines(events: TranscriptEvent[], scope: string | undefined, width: number): string[] {
  const lines: string[] = [];
  const results = new Map<string, Extract<TranscriptEvent, { t: "result" }>>();
  for (const e of events) if (e.t === "result" && e.id && e.scope === scope) results.set(e.id, e);
  const agents = subagentsOf(events);
  // Primeira linha com a marca, as demais alinhadas embaixo dela.
  const block = (mark: string, text: string, style: (t: string) => string = (t) => t, max = Infinity) => {
    const body = sanitizeTerminal(text).trim().split("\n").flatMap((l) => wrapCells(l, Math.max(4, width - 2)));
    body.slice(0, max).forEach((l, i) => lines.push(`${i === 0 ? mark : " "} ${style(l)}`));
    if (body.length > max) lines.push(`  ${faint(`… +${body.length - max} linhas`)}`);
  };
  const underTool = (body: string[], hidden: number, style: (t: string) => string) => {
    body.forEach((l, i) => lines.push(`  ${muted(i === 0 ? "⎿" : " ")}  ${style(fit(l, width - 5))}`));
    if (hidden > 0) lines.push(`     ${faint(fit(`… +${hidden} linhas`, width - 5))}`);
  };
  const drawResult = (e: Extract<TranscriptEvent, { t: "result" }>) => {
    const style = e.error ? danger : muted;
    const body = sanitizeTerminal(e.text).split("\n").filter((l) => l.trim());
    underTool(body.length ? body.slice(0, MAX_RESULT_LINES) : ["(sem saída)"], Math.max(0, e.lines - MAX_RESULT_LINES), style);
  };

  for (const e of events) {
    if (e.t === "subagent" || e.t === "task" || e.scope !== scope) continue;
    if (e.t === "result") {
      if (!e.id) drawResult(e); // comando sem id: o resultado vem logo depois dele
      continue;
    }
    // Uma linha de respiro entre blocos; ferramentas em sequência ficam juntas.
    if (lines.length) lines.push("");
    if (e.t === "user") block(accent("❯"), e.text, bold);
    else if (e.t === "text") markdownLines(e.text, Math.max(4, width - 2)).forEach((l, i) => lines.push(l || i === 0 ? `${i === 0 ? "⏺" : " "} ${l}` : ""));
    else if (e.t === "thinking") block(faint("✻"), e.text, dim, MAX_THINKING_LINES);
    else if (e.t === "note") block(warn("!"), e.text, muted);
    else if (e.t === "end") {
      const word = e.cancelled ? "cancelado" : e.ok ? "concluído" : "falhou";
      const cost = e.costUsd ? ` · conversa US$ ${e.costUsd.toFixed(4)}` : "";
      const detail = metrics(e.ms, e.tokens);
      block(e.ok ? ok("✓") : danger("✗"), `${word}${detail ? ` · ${detail}` : ""}${cost}${e.error ? `\n${e.error}` : ""}`, e.ok ? muted : danger, 8);
    } else if (e.t === "tool") {
      const result = results.get(e.id);
      const agent = agents.get(e.id);
      const mark = result ? (result.error ? danger("⏺") : ok("⏺")) : accent("⏺");
      lines.push(`${mark} ${fit(oneLine(e.summary), width - 2)}`);
      if (agent) {
        const detail = metrics(agent.ms, agent.tokens);
        underTool([`${STATUS_WORD[agent.status]}${detail ? ` · ${detail}` : ""} · abra na lista abaixo para ver a conversa dele`], 0, agent.status === "failed" ? danger : muted);
      } else if (result) drawResult(result);
    }
  }
  return lines;
}

// O quadro é redesenhado a cada tecla e a cada tick; quebrar milhares de
// eventos de novo só vale quando algo mudou. A transcrição só cresce no
// fim, então as pontas e o tamanho dizem se ela é a mesma (a lista em si
// é remontada quando a conversa tem mais de um run).
let memo: { first: TranscriptEvent; last: TranscriptEvent; count: number; scope?: string; width: number; lines: string[] } | undefined;
function cachedLines(events: TranscriptEvent[], scope: string | undefined, width: number): string[] {
  if (!events.length) return [];
  const first = events[0];
  const last = events[events.length - 1];
  if (memo && memo.first === first && memo.last === last && memo.count === events.length && memo.scope === scope && memo.width === width) return memo.lines;
  memo = { first, last, count: events.length, scope, width, lines: transcriptLines(events, scope, width) };
  return memo.lines;
}

const MAX_TASK_LINES = 6;

/** As tarefas do agente aberto. Terminado o trabalho, só ficam na tela se alguma não foi concluída. */
function taskLines(open: SessionItem, events: TranscriptEvent[], width: number, room: number): string[] {
  const tasks = tasksOf(events, open.scope);
  const done = tasks.filter((t) => t.status === "completed").length;
  if (room < 3 || !tasks.length || (open.status !== "running" && done === tasks.length)) return [];
  const rows = Math.min(MAX_TASK_LINES, room) - 1;
  // Lista maior que o espaço: a janela acompanha a primeira tarefa em aberto.
  const next = tasks.findIndex((t) => t.status !== "completed");
  const from = Math.max(0, Math.min(next < 0 ? tasks.length : next - 1, tasks.length - rows));
  const draw = { pending: (t: string) => `${muted("☐")} ${t}`, in_progress: (t: string) => `${accent("◐")} ${bold(t)}`, completed: (t: string) => `${ok("☑")} ${muted(t)}`, deleted: (t: string) => t };
  return [muted(fit(`tarefas ${done}/${tasks.length}`, width)), ...tasks.slice(from, from + rows).map((t) => `  ${draw[t.status](fit(oneLine(t.title), width - 5))}`)];
}

/** Cabeçalho, aviso, duas réguas e dica; o input entra à parte porque cresce com o texto. */
const CHROME = 5;
/** As linhas do cabeçalho grande além da única linha do pequeno. */
const extraHeader = (width: number, height: number): number => (roomyHeader(width, height) ? header("session", { records: [] }, width, height, 0).length - 1 : 0);
const MAX_INPUT_LINES = 4;

function sessionInput(open: SessionItem, state: TuiState, width: number): string[] {
  const mark = `${accent("❯")} `;
  const typing = state.session.focus === "input";
  if (state.input) return typing ? inputLines(mark, inputEditor(state), width, MAX_INPUT_LINES) : [`${mark}${fit(oneLine(state.input), width - 3)}`];
  const name = oneLine(open.name);
  const placeholder = open.blocked ?? (open.kind === "main" ? "fale com o Maestro · / comandos · @ arquivos" : open.live ? `fale com ${name} enquanto ele trabalha` : `continue a conversa com ${name}`);
  return [`${mark}${typing ? "▌" : ""}${dim(fit(placeholder, width - 3))}`];
}

function layout(data: TuiData, state: TuiState, now: number, width: number, height: number) {
  const items = sessionItems(data, state.session.open, state.maestroPending, now);
  const open = openItem(items, state.session.open);
  const lines = cachedLines(ownerEvents(data, open.owner), open.scope, width);
  const input = sessionInput(open, state, width);
  const free = height - CHROME - extraHeader(width, height) - input.length;
  const maxRows = Math.max(1, Math.min(12, Math.floor(free / 2.5)));
  // O autocompletar ocupa o lugar da lista enquanto está aberto.
  const menu = openCompletion(state, data.completion);
  const listRows = Math.min(menu?.items.length ?? items.length, maxRows);
  const tasks = taskLines(open, ownerEvents(data, open.owner), width, Math.floor((free - listRows) / 2));
  return { items, open, lines, input, listRows, menu, tasks, viewport: Math.max(1, free - listRows - tasks.length) };
}

export function sessionKeyContext(data: TuiData, state: TuiState, now: number, width: number, height: number): SessionKeyContext {
  const { items, lines, viewport } = layout(data, state, now, Math.max(1, width - 1), height);
  return { items, total: lines.length, viewport, completion: data.completion };
}

function itemLine(item: SessionItem, state: TuiState, now: number, width: number): string {
  const { focus, cursor, open } = state.session;
  const pulse = PULSE[state.frame % PULSE.length];
  const mark = { idle: muted("○"), running: accent(pulse), done: ok("✓"), failed: danger("✗"), cancelled: muted("⊘") }[item.status];
  const at = focus === "list" && cursor === item.id;
  const stale = item.last && heartbeat(item.last, now).stale ? ` · sem sinal há ${fmtDuration(heartbeat(item.last, now).ageMs)}` : "";
  const right = `${metrics(item.ms || undefined, item.tokens)}${stale}`.replace(/^ · /, "");
  const indent = "  ".repeat(Math.min(item.depth, 4));
  const nameWidth = Math.max(6, Math.min(22, Math.floor(width / 4)));
  const name = fit(oneLine(item.name), nameWidth);
  const hidden = item.hiddenSubagents ? ` (+${item.hiddenSubagents} subagente${item.hiddenSubagents > 1 ? "s" : ""})` : "";
  const left = `${at ? "❯" : " "} ${indent}${mark} ${item.id === open ? bold(name) : name}`;
  const room = width - visibleWidth(left) - visibleWidth(right) - 4;
  const where = item.kind === "run" ? item.last?.card ?? item.last?.epic : undefined;
  // O despacho começa com "OBJETIVO:"; numa linha só, o rótulo rouba o lugar do assunto.
  const about = `${where ? `${where} · ` : ""}${taskTitle(item.task)}${hidden}`;
  const task = room > 4 ? `  ${muted(fit(about, room))}` : "";
  const body = `${left}${task}`;
  const line = visibleWidth(body) + visibleWidth(right) + 2 <= width ? `${padEndVisible(body, width - visibleWidth(right) - 1)}${stale ? warn(right) : muted(right)}` : body;
  return at ? selectedStyle(line) : line;
}

/** A view de sessão: a transcrição aberta em cima; input e lista de agentes embaixo. */
export function renderSession(data: TuiData, state: TuiState, now: number, fullWidth: number, height: number): string {
  const width = Math.max(1, fullWidth - 1); // a última coluna fica livre: o ESC[K do redraw apagaria a letra dela
  const { items, open, lines, input, listRows, menu, tasks, viewport } = layout(data, state, now, width, height);
  const { top, focus, cursor, notice, sending } = state.session;
  const spin = accent(SPINNER[state.frame % SPINNER.length]);

  const maxTop = Math.max(0, lines.length - viewport);
  const from = top === undefined ? maxTop : Math.min(top, maxTop);
  const visible = lines.slice(from, from + viewport);
  if (!lines.length) visible.push(...(open.kind === "main" ? homeLines(data, now, width, viewport) : [muted(fit("aguardando o primeiro sinal do agente…", width))]));
  while (visible.length < viewport) visible.push("");

  const below = lines.length - from - viewport;
  let status = "";
  if (notice) status = warn(fit(sanitizeTerminal(notice.replace(/\n/g, " ")), width));
  else if (top !== undefined && below > 0) status = warn(fit(`acompanhamento pausado · ${below} linhas abaixo · End volta ao fim`, width));
  else if (state.mode === "executing") status = `${spin} ${muted("executando comando… (pode navegar)")}`;
  else if (sending && open.owner === sending) status = `${spin} ${muted("entregando a mensagem…")}`;
  else if (open.status === "running") {
    const doing = open.kind === "main" ? ["Maestro pensando…", queueLine(state)].filter(Boolean).join(" · ") : `trabalhando há ${fmtDuration(open.ms ?? 0)}${open.kind === "run" && open.last?.activity ? ` · ${oneLine(open.last.activity)}` : ""}`;
    status = `${spin} ${muted(fit(doing, width - 2))}`;
  }

  const at = Math.max(0, items.findIndex((i) => i.id === (focus === "list" ? cursor : open.id)));
  const firstItem = Math.max(0, Math.min(at - Math.floor(listRows / 2), items.length - listRows));
  const more = items.length > listRows ? ` · ${at + 1}/${items.length}` : "";
  const hint = focus === "list" ? `↑/↓ escolhe · Enter abre · x cancela · Esc main${more}` : `↓ agentes${more} · PgUp/PgDn rola · Esc main · Tab troca de aba · Ctrl+C sai`;
  const rule = faint("─".repeat(width));
  const attention = attentionItems(data, now).length;
  const who = open.kind === "main" ? "" : muted(` · ${oneLine(open.name)} · ${taskTitle(open.task)}`);
  return [
...(roomyHeader(width, height) ? header("session", data, width, height, attention, who) : [`${tabBar("session", width, attention)}${who}`]).map((l) => clip(l, width)),
    ...visible,
    ...tasks,
    status,
    rule,
    ...input,
    rule,
    ...(menu ? completionLines(menu, Math.min(state.session.menu?.index ?? 0, menu.items.length - 1), width, listRows) : items.slice(firstItem, firstItem + listRows).map((i) => itemLine(i, state, now, width))),
    dim(fit(menu ? "↑/↓ escolhe · Tab completa · Esc fecha" : hint, width)),
  ]
    .slice(-Math.max(1, height))
    .join("\n");
}
