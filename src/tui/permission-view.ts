import { ruleFor, type Decision, type PendingPermission } from "../live.js";
import { cleanLine, cleanText, hiddenCount } from "../sanitize.js";
import { accent, bold, danger, dim, muted, ok, selected, warn } from "../theme.js";

/**
 * O cartão de permissão: o que o agente quer fazer, inteiro e rolável, e
 * as três respostas. Número só escolhe; quem responde é o Enter depois de
 * uma escolha. A escolha pertence ao pedido que está na tela e zera quando
 * ele muda, para um Enter atrasado nunca cair no pedido seguinte.
 */
export interface PermissionUi {
  open: boolean;
  key?: string;
  choice?: 1 | 2 | 3;
  scroll: number;
  /** Definido = digitando o motivo da negativa. */
  reason?: string;
}

export interface ScreenSize {
  width: number;
  height: number;
}

export const initialPermissionUi = (): PermissionUi => ({ open: false, scroll: 0 });

const MIN = { width: 60, height: 10 };
/** Título, quem pede, aviso de corte, três opções e rodapé. */
const FIXED_LINES = 7;

const tooSmall = (s: ScreenSize) => s.width < MIN.width || s.height < MIN.height;

/** Caractere largo ocupa duas colunas; na dúvida conta dois, para a linha nunca passar da tela. */
const cellWidth = (ch: string) => (/[\u1100-\u115f\u2e80-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{10000}-\u{10ffff}]|\p{Emoji_Presentation}/u.test(ch) ? 2 : 1);

/** Quebra na largura, sem perder nada. A calha │ abre a linha real e ┊ marca a continuação dela. */
function wrap(text: string, width: number, paint: (t: string) => string = (t) => t): string[] {
  const out: string[] = [];
  for (const real of cleanText(text).split("\n")) {
    let row = "";
    let used = 0;
    let gutter = "│";
    const flush = () => {
      out.push(`${muted(gutter)} ${paint(row)}`);
      gutter = "┊";
      row = "";
      used = 0;
    };
    for (const ch of real) {
      const w = cellWidth(ch);
      if (used + w > width - 2) flush();
      row += ch;
      used += w;
    }
    flush();
  }
  return out;
}

function clip(text: string, width: number): string {
  let out = "";
  let used = 0;
  for (const ch of cleanLine(text)) {
    used += cellWidth(ch);
    if (used > width - 1) return `${out}…`;
    out += ch;
  }
  return out;
}

const asText = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? String(v));

/** O conteúdo do pedido. Todo parâmetro aparece: o que não tem desenho próprio sai como nome e valor. */
function requestLines(req: PendingPermission, width: number): string[] {
  const { toolName, input } = req;
  const out: string[] = [];
  const shown = new Set<string>();
  const field = (label: string, value: unknown, paint?: (t: string) => string) => out.push(muted(label), ...wrap(asText(value), width, paint));
  const signed = (sign: string, key: string, paint: (t: string) => string) => {
    if (typeof input[key] !== "string") return;
    shown.add(key);
    out.push(...wrap((input[key] as string).split("\n").map((l) => `${sign} ${l}`).join("\n"), width, paint));
  };
  if (toolName === "Bash" && typeof input.command === "string") {
    shown.add("command");
    field("comando", input.command, bold);
  } else if ((toolName === "Edit" || toolName === "Write") && typeof input.file_path === "string") {
    shown.add("file_path");
    field("arquivo", input.file_path, bold);
    out.push(muted(toolName === "Edit" ? "mudança" : "conteúdo"));
    if (toolName === "Edit") {
      signed("-", "old_string", danger);
      signed("+", "new_string", ok);
    } else signed("+", "content", ok);
  }
  for (const [key, value] of Object.entries(input)) if (!shown.has(key)) out.push(...wrap(`${key}: ${asText(value)}`, width));
  if (req.description && req.description !== input.description) out.push(...wrap(`descrição: ${req.description}`, width, muted));
  return out;
}

function layout(req: PendingPermission, ui: PermissionUi, size: ScreenSize) {
  const body = requestLines(req, size.width);
  const values = Object.entries(req.input).map(([k, v]) => k + asText(v));
  const hidden = hiddenCount([req.agent, req.epic ?? "", req.toolName, req.description ?? "", ...values].join(""));
  const page = Math.max(1, size.height - FIXED_LINES - (hidden ? 1 : 0) - (ui.reason !== undefined ? 1 : 0));
  const max = Math.max(0, body.length - page);
  return { body, hidden, page, max, top: Math.min(ui.scroll, max) };
}

export function renderPermissionCard(pending: PendingPermission[], ui: PermissionUi, size: ScreenSize): string {
  const index = pending.findIndex((p) => p.key === ui.key);
  const req = pending[index];
  if (!req) return [warn("este pedido saiu da fila sem precisar da sua resposta"), dim("Enter ou Esc: continuar")].join("\n");
  if (tooSmall(size)) return [warn(`${pending.length} pedido(s) de permissão`), "aumente o terminal para decidir", dim("Esc: voltar")].join("\n");
  const w = size.width;
  const { body, hidden, page, top } = layout(req, ui, size);
  const below = Math.max(0, body.length - page - top);
  const option = (n: 1 | 2 | 3, label: string) => (ui.choice === n ? selected(`❯ ${n} ${label}`) : `  ${n} ${label}`);
  const hints = [ui.choice ? "Enter: confirmar" : "1, 2 ou 3: escolher", ...(pending.length > 1 ? ["←→: outro pedido"] : []), "Esc: sair sem responder"];
  return [
    `${accent("◆")} ${bold("PERMISSÃO")} ${muted(`· ${index + 1} de ${pending.length}`)}`,
    clip(`${req.agent} · ${req.epic ?? "sem épico"} · quer usar ${req.toolName}`, w),
    ...body.slice(top, top + page),
    top || below ? warn(`CORTADO: ${top} linha(s) acima, ${below} abaixo. ↑↓ ou PgUp/PgDn`) : muted("pedido inteiro na tela"),
    ...(hidden ? [warn(`${hidden} caracteres invisíveis, mostrados como ⟨U+…⟩`)] : []),
    option(1, "permitir uma vez"),
    option(2, `permitir neste run: ${ruleFor(req.toolName, req.input).label}`),
    option(3, "negar com motivo"),
    ...(ui.reason !== undefined
      ? [`motivo ${muted(">")} ${tail(cleanLine(ui.reason), Math.floor(w / 2))}▌`, dim("Enter: negar com este motivo · Esc: voltar às opções")]
      : [dim(hints.join(" · "))]),
  ].join("\n");
}

/** O fim do que está sendo digitado, para o cursor ficar sempre visível. */
export function tail(text: string, width: number): string {
  const chars = [...text];
  return chars.length > width ? `…${chars.slice(-(width - 1)).join("")}` : text;
}

/** Edição de uma linha de texto; `undefined` = a tecla não edita. */
export function editText(text: string, key: string): string | undefined {
  if (key === "\u007f" || key === "\b") return [...text].slice(0, -1).join("");
  return [...key].length === 1 && !/\p{Cc}/u.test(key) ? text + key : undefined;
}

export function applyPermissionKey(
  ui: PermissionUi,
  key: string,
  pending: PendingPermission[],
  size: ScreenSize,
): { ui: PermissionUi; answer?: { key: string; decision: Decision } } {
  ui = syncPermission(ui, pending);
  const index = pending.findIndex((p) => p.key === ui.key);
  const req = pending[index];
  if (!req) return { ui: key === "\r" || key === "\u001b" ? openPermission(pending) : ui };
  if (ui.reason !== undefined) {
    if (key === "\u001b") return { ui: { ...ui, reason: undefined } };
    if (key === "\r") return { ui: next(pending, index), answer: { key: req.key, decision: { behavior: "deny", message: ui.reason.trim() || "negado pelo usuário" } } };
    return { ui: { ...ui, reason: editText(ui.reason, key) ?? ui.reason } };
  }
  if (key === "\u001b") return { ui: initialPermissionUi() };
  if (tooSmall(size)) return { ui };
  const { page, max, top } = layout(req, ui, size);
  const scrollTo = (n: number) => ({ ui: { ...ui, scroll: Math.max(0, Math.min(n, max)) } });
  switch (key) {
    case "1":
    case "2":
    case "3":
      return { ui: { ...ui, choice: Number(key) as 1 | 2 | 3 } };
    case "\r":
      if (!ui.choice) return { ui };
      if (ui.choice === 3) return { ui: { ...ui, reason: "" } };
      return { ui: next(pending, index), answer: { key: req.key, decision: ui.choice === 2 ? { behavior: "allow", remember: true } : { behavior: "allow" } } };
    case "\u001b[A":
      return scrollTo(top - 1);
    case "\u001b[B":
      return scrollTo(top + 1);
    case "\u001b[5~":
      return scrollTo(top - Math.max(1, page - 3));
    case "\u001b[6~":
      return scrollTo(top + Math.max(1, page - 3));
    case "\u001b[C":
    case "\u001b[D": {
      const step = key === "\u001b[C" ? 1 : pending.length - 1;
      return { ui: { open: true, scroll: 0, key: pending[(index + step) % pending.length].key } };
    }
  }
  return { ui };
}

const next = (pending: PendingPermission[], index: number): PermissionUi => {
  const following = pending[index + 1] ?? pending[index - 1];
  return following ? { open: true, scroll: 0, key: following.key } : initialPermissionUi();
};

/** Abre o cartão no primeiro pedido da fila; sem fila, fica fechado. */
export function openPermission(pending: PendingPermission[]): PermissionUi {
  return pending.length ? { open: true, scroll: 0, key: pending[0].key } : initialPermissionUi();
}

/**
 * Quando o pedido da tela sai da fila sozinho, passa ao próximo sem escolha
 * nenhuma. Quem está digitando um motivo continua onde está até o Enter ou
 * o Esc: senão o resto da frase viraria tecla de decisão no pedido seguinte.
 */
export function syncPermission(ui: PermissionUi, pending: PendingPermission[]): PermissionUi {
  return !ui.open || ui.reason !== undefined || pending.some((p) => p.key === ui.key) ? ui : openPermission(pending);
}
