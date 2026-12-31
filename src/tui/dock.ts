import { runTitle } from "./task-title.js";
import { accent, bold, dim, faint, muted } from "../theme.js";
import { inputLines } from "./input.js";
import { markdownLines } from "./markdown.js";
import { fmtDuration } from "./format.js";
import { inputEditor, type TuiData, type TuiState } from "./state.js";
import { clip, fit, oneLine } from "./text.js";

const MAX_CHAT = 10;

/** A última troca com o Maestro: a pergunta em uma linha e a resposta com o markdown desenhado. */
export function chatTail(state: TuiState, width: number, max = MAX_CHAT): string[] {
  const last = state.chat.at(-1);
  if (!last || max < 1) return [];
  const reply = last.role === "maestro" ? last : undefined;
  const asked = reply ? state.chat.at(-2) : last;
  const question = asked?.role === "user" ? [`${accent("❯")} ${bold(fit(oneLine(asked.text), width - 2))}`] : [];
  const body = reply ? markdownLines(reply.text, Math.max(4, width - 2)) : [];
  const head = max > 2 || !reply ? question : [];
  const room = Math.max(1, max - head.length);
  const shown = body.length > room ? body.slice(0, Math.max(1, room - 1)) : body;
  const lines = shown.map((l, i) => (l || i === 0 ? `${i === 0 ? "⏺" : " "} ${l}` : ""));
  const hidden = body.length - shown.length;
  if (hidden && room > 1) lines.push(`  ${faint(fit(`… +${hidden} linhas · leia na aba Conversa`, width - 2))}`);
  else if (hidden) lines[0] = `${clip(lines[0], width - 2)}${lines[0].endsWith("…") ? "" : " …"}`;
  return [...head, ...lines];
}

const MODE_HINT: Partial<Record<TuiState["mode"], string>> = {
  input: "conversa com a IA · Enter envia · ↑ histórico · Esc cancela",
  command: "comando exato, nenhuma IA interpreta · Enter roda · ↑ histórico · Esc cancela",
};
const activity = (state: TuiState): string | undefined =>
  state.mode === "executing" ? "executando comando… (pode navegar)" : state.mode === "thinking" || state.maestroPending ? "Maestro pensando… (pode navegar)" : undefined;

/** As falas que esperam o Maestro, em uma linha. */
export function queueLine(state: TuiState): string | undefined {
  if (!state.queue.length) return undefined;
  return `na fila (${state.queue.length}): ${state.queue.map((t, i) => `${i + 1}. ${fit(oneLine(t.shown ?? t.text), 48)}`).join(" · ")}`;
}

/** Quem está trabalhando agora, em qualquer épico: é o sinal de que o despacho andou. */
export function workingLine(data: TuiData, now: number): string | undefined {
  const running = data.records.filter((r) => r.status === "running" && !r.orphan).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  if (!running.length) return undefined;
  const [r] = running;
  const count = running.length > 1 ? `${running.length} agentes trabalhando · ` : "";
  return `${count}${oneLine(r.agent)}${r.card ?? r.epic ? ` no ${r.card ?? r.epic}` : ""} há ${fmtDuration(now - Date.parse(r.startedAt))} · ${r.activity ? oneLine(r.activity) : runTitle(r, data.records)}`;
}

/**
 * O pé de toda tela, como na conversa: última troca, o que está
 * acontecendo, o campo entre réguas e os atalhos. `room` é a altura
 * disponível: faltando espaço saem a troca, o aviso e as réguas, nesta
 * ordem. O texto sendo digitado e o último atalho nunca saem.
 */
export function dockLines(state: TuiState, spin: string, width: number, hints: string[], room = Infinity, maxChat = MAX_CHAT, working?: string): string[] {
  const typing = state.mode === "input" || state.mode === "command";
  let hint = typing ? [state.replyTo ? `respondendo: ${oneLine(state.replyTo.text)} · Enter envia · Esc desiste` : MODE_HINT[state.mode]!] : hints;
  if (hint.length + (typing ? 1 : 0) > room) hint = hint.slice(-1);
  let left = room - hint.length;
  const mark = `${accent(state.mode === "command" ? ":" : "❯")} `;
  let input = typing ? inputLines(mark, inputEditor(state), width, Math.max(1, Math.min(6, left))) : [`${mark}${dim(fit("i fala com o Maestro · / abre o menu · Tab troca de aba", width - 2))}`];
  const boxed = left >= input.length + 2;
  if (!boxed && !typing) input = [];
  left -= input.length + (boxed ? 2 : 0);
  const doing = [activity(state), working].filter(Boolean).join(" · ") || undefined;
  const status = doing && left >= 1 ? [`${accent(spin)} ${muted(fit(doing, width - 2))}`] : [];
  left -= status.length;
  const queued = queueLine(state);
  const removable = state.queue.some((t) => !t.auto) ? " · d tira a última" : "";
  if (queued && left >= 1) {
    status.push(`⏳ ${muted(fit(queued, width - 3 - removable.length) + removable)}`);
    left--;
  }
  const chat = left >= 2 ? chatTail(state, width, Math.min(maxChat, left - (status.length ? 2 : 1))) : [];
  const rule = boxed ? [faint("─".repeat(width))] : [];
  return [...(chat.length ? [``, ...chat] : []), ...(chat.length && status.length ? [``] : []), ...status, ...rule, ...input, ...rule, ...hint.map((h) => dim(fit(h, width)))];
}
