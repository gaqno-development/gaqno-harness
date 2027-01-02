import type { LiveHub } from "../live.js";
import { cleanLine } from "../sanitize.js";
import { bold, dim, muted, truncateVisible, warn } from "../theme.js";
import type { RunRecord } from "../types.js";
import { applyPermissionKey, editText, initialPermissionUi, openPermission, renderPermissionCard, syncPermission, tail, type PermissionUi, type ScreenSize } from "./permission-view.js";
import { PASTE_END, PASTE_START } from "./input.js";
import type { TuiState } from "./state.js";

/**
 * A camada viva por cima de qualquer tela: contador de permissões, cartão
 * focado e a linha de mensagem para um agente em execução. O loop entrega
 * cada tecla aqui primeiro; `undefined` devolve a tecla para a tela.
 */
/** Ctrl+P: não é letra, então abre o cartão até com o input em foco. */
export const PERMISSION_KEY = "\u0010";
export const MESSAGE_KEY = "m";

export interface LiveUi {
  permission: PermissionUi;
  message?: { runId: string; agent: string; text: string };
  /** Colagem em curso nesta camada: vira texto de mensagem ou de motivo, nunca decisão nem envio. */
  pasting?: boolean;
  notice?: string;
}

export interface LiveScreen {
  hub: LiveHub;
  state: TuiState;
  records: RunRecord[];
  size: ScreenSize;
}

export const initialLiveUi = (): LiveUi => ({ permission: initialPermissionUi() });

/** Pergunta aberta ou colagem em curso na tela de baixo: nenhuma tecla é desviada. */
const answering = (s: TuiState) => Boolean(s.confirm || s.detailUi?.prompt) || s.edit.paste !== undefined;
const typing = (s: TuiState) => s.mode === "input" || s.mode === "command";
const inEpic = (s: TuiState) => (s.view === "detail" || s.view === "thinking") && Boolean(s.detailKey);

/** Abre a linha de mensagem para um run. É o ponto de entrada de outra tela (a view de sessão). */
export function openMessage(ui: LiveUi, target: { runId: string; agent: string }): LiveUi {
  return { ...ui, notice: undefined, message: { runId: target.runId, agent: target.agent, text: "" } };
}

export function liveKey(ui: LiveUi, key: string, ctx: LiveScreen): LiveUi | undefined {
  const { hub, state } = ctx;
  if (key === "\u0003") return undefined;
  if (ui.message || ui.permission.open || ui.pasting) {
    if (key === PASTE_START) return { ...ui, pasting: true };
    if (key === PASTE_END) return { ...ui, pasting: false };
    if (ui.pasting) {
      if (!ui.message && ui.permission.reason === undefined) return ui;
      if (key === "\r" || key === "\n" || key === "\t") key = " ";
      if (key === "\u001b" || key === "\u007f") return ui;
    }
  }
  if (ui.message) {
    const { message } = ui;
    if (key === "\u001b") return { ...ui, message: undefined, notice: undefined };
    if (key !== "\r") return { ...ui, message: { ...message, text: editText(message.text, key) ?? message.text } };
    const text = message.text.trim();
    if (!text) return { ...ui, message: undefined };
    if (hub.send(message.runId, text)) return { ...ui, message: undefined, notice: `mensagem entregue a ${cleanLine(message.agent)}` };
    return { ...ui, notice: `a sessão de ${cleanLine(message.agent)} terminou: a mensagem não foi entregue` };
  }
  if (ui.permission.open) {
    const result = applyPermissionKey(ui.permission, key, hub.pending(), ctx.size);
    if (result.answer) hub.respond(result.answer.key, result.answer.decision);
    return { ...ui, permission: syncPermission(result.ui, hub.pending()) };
  }
  if (answering(state)) return undefined;
  if (key === PERMISSION_KEY && hub.pending().length) return { ...ui, notice: undefined, permission: openPermission(hub.pending()) };
  if (typing(state)) return undefined;
  if (key === MESSAGE_KEY && state.mode === "nav" && inEpic(state)) {
    const target = hub.sessions().filter((s) => s.epic === state.detailKey).pop();
    if (target) return openMessage(ui, target);
    const other = ctx.records.find((r) => r.epic === state.detailKey && r.status === "running");
    return { ...ui, notice: other ? `${cleanLine(other.agent)} via ${other.provider} não recebe mensagem por esta tela` : "nenhum agente rodando neste épico" };
  }
  return undefined;
}

/** Os avisos do topo. O loop desconta a altura deles da tela de baixo. */
export function bannerLines(ui: LiveUi, ctx: LiveScreen): string[] {
  const { hub, state, size } = ctx;
  const lines: string[] = [];
  const pending = hub.pending();
  if (pending.length) {
    const label = pending.length === 1 ? "1 pedido de permissão" : `${pending.length} pedidos de permissão`;
    const who = [...new Set(pending.map((p) => cleanLine(p.agent)))].join(", ");
    lines.push(`${warn(bold(`▲ ${label}`))} · Ctrl+P: ver ${muted(`· ${who}`)}`);
  }
  if (ui.message) lines.push(`${bold(`mensagem para ${cleanLine(ui.message.agent)}`)} ${muted(">")} ${tail(cleanLine(ui.message.text), Math.floor(size.width / 2))}▌ ${dim("Enter envia · Esc cancela")}`);
  if (ui.notice) lines.push(muted(ui.notice));
  if (inEpic(state) && !ui.message) {
    const running = ctx.records.filter((r) => r.epic === state.detailKey && r.status === "running");
    const apart = [...new Set(running.map((r) => r.provider))].filter((id) => ["codex", "opencode", "antigravity"].includes(id));
    if (apart.length) lines.push(muted(`${apart.join(" e ")} ${apart.length > 1 ? "seguem" : "segue"} a própria política de permissão: os pedidos não chegam aqui`));
    if (hub.sessions().some((s) => s.epic === state.detailKey)) lines.push(dim(`${MESSAGE_KEY}: falar com o agente em execução`));
  }
  return lines;
}

/** Compõe a tela com a camada viva. Com aviso no topo, corta embaixo para o terminal não rolar o aviso para fora. */
export function decorateScreen(screen: string, ui: LiveUi, ctx: LiveScreen): string {
  const permission = syncPermission(ui.permission, ctx.hub.pending());
  if (permission.open) return renderPermissionCard(ctx.hub.pending(), permission, ctx.size);
  const top = bannerLines(ui, ctx);
  if (!top.length) return screen;
  return [...top.map((l) => truncateVisible(l, ctx.size.width)), ...screen.split("\n")].slice(0, ctx.size.height).join("\n");
}
