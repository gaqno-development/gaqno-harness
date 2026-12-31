import { visibleWidth } from "../theme.js";
import { wrapText } from "./scroll.js";

/**
 * O editor de uma linha de entrada, como redutor puro: não conhece view,
 * mode nem TTY. O cursor conta code points, então emoji e acento nunca
 * ficam pela metade.
 */
export interface InputEditor {
  text: string;
  /** Posição em code points. Sem valor = fim do texto. */
  cursor?: number;
  /** Entradas já enviadas, da mais antiga pra mais nova. */
  history: string[];
  /** Navegação de histórico em curso: a entrada mostrada e o texto que estava sendo escrito. */
  recall?: { index: number; draft: string };
  /** Colagem em curso (bracketed paste): o que já chegou. */
  paste?: string;
}

export const PASTE_START = "\u001b[200~";
export const PASTE_END = "\u001b[201~";
const HISTORY_LIMIT = 100;

export const emptyInput = (history: string[] = []): InputEditor => ({ text: "", history });

/** Anda no histórico (-1 = mais antiga, 1 = mais nova). Passar da mais nova devolve o rascunho. */
export function recallHistory(editor: InputEditor, step: -1 | 1): InputEditor {
  const { history, recall } = editor;
  const index = Math.max(0, (recall?.index ?? history.length) + step);
  const draft = recall?.draft ?? editor.text;
  if (index >= history.length) return recall ? { ...editor, text: draft, cursor: undefined, recall: undefined } : editor;
  return { ...editor, text: history[index], cursor: undefined, recall: { index, draft } };
}

/**
 * Aplica uma tecla ao editor. `handled: false` devolve a tecla pra quem
 * chamou: Enter e Esc sempre, e ↑/↓ quando o input está vazio e não há
 * histórico em curso (quem quiser começar o histórico no input vazio
 * chama `recallHistory`).
 */
export function editInput(editor: InputEditor, key: string): { editor: InputEditor; handled: boolean } {
  const chars = [...editor.text];
  const at = Math.min(editor.cursor ?? chars.length, chars.length);
  const done = (next: Partial<InputEditor>) => ({ editor: { ...editor, ...next }, handled: true });
  /** Troca o trecho [from, to) e deixa o cursor depois do que entrou. */
  const replace = (from: number, to: number, insert = "") =>
    done({
      text: [...chars.slice(0, from), insert, ...chars.slice(to)].join(""),
      cursor: from + [...insert].length,
      recall: undefined,
      paste: undefined,
    });

  if (key === PASTE_START) return done({ paste: "" });
  if (editor.paste !== undefined) {
    // Terminal que perde o fim da colagem não prende o input: Esc fecha.
    if (key === PASTE_END || key === "\u001b") {
      const text = editor.paste.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
      return replace(at, at, text);
    }
    return done(key.startsWith("\u001b") ? {} : { paste: editor.paste + key });
  }

  switch (key) {
    case "\u001b[D":
      return done({ cursor: Math.max(0, at - 1) });
    case "\u001b[C":
      return done({ cursor: Math.min(chars.length, at + 1) });
    case "\u001b[H":
    case "\u0001":
      return done({ cursor: 0 });
    case "\u001b[F":
    case "\u0005":
      return done({ cursor: chars.length });
    case "\u007f":
    case "\b":
      return replace(Math.max(0, at - 1), at);
    case "\u001b[3~":
      return replace(at, Math.min(chars.length, at + 1));
    case "\u0015":
      return replace(0, at);
    case "\u0017": {
      let from = at;
      while (from > 0 && /\s/.test(chars[from - 1])) from--;
      while (from > 0 && !/\s/.test(chars[from - 1])) from--;
      return replace(from, at);
    }
    case "\u001b[A":
    case "\u001b[B":
      if (!editor.text && !editor.recall) return { editor, handled: false };
      return { editor: recallHistory(editor, key === "\u001b[A" ? -1 : 1), handled: true };
  }
  if (!key || /[\x00-\x1f\x7f-\x9f]/.test(key)) return { editor, handled: false };
  return replace(at, at, key);
}

/** Fecha a entrada: devolve o texto aparado e o editor limpo, com o texto no histórico. */
export function commitInput(editor: InputEditor): { text: string; editor: InputEditor } {
  const text = editor.text.trim();
  const { history } = editor;
  const next = text && history.at(-1) !== text ? [...history, text].slice(-HISTORY_LIMIT) : history;
  return { text, editor: emptyInput(next) };
}

/** Desenha o input com o cursor, quebrado na largura; texto alto mostra a janela em volta do cursor. */
export function inputLines(prompt: string, editor: InputEditor, width: number, maxLines = 6): string[] {
  const chars = [...editor.text];
  const at = Math.min(editor.cursor ?? chars.length, chars.length);
  const indent = visibleWidth(prompt);
  const room = Math.max(2, width - indent);
  const before = wrapText(`${chars.slice(0, at).join("")}▌`, room).length;
  const lines = wrapText([...chars.slice(0, at), "▌", ...chars.slice(at)].join(""), room).map((line, i) => (i ? " ".repeat(indent) : prompt) + line);
  const from = Math.max(0, Math.min(before - Math.ceil(maxLines / 2), lines.length - maxLines));
  return lines.slice(from, from + maxLines);
}
