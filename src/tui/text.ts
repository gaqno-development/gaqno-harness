import { truncateVisible, visibleWidth } from "../theme.js";

/**
 * Texto de ferramenta e de modelo é entrada não confiável: sai daqui
 * sem sequência de escape (CSI, OSC, DCS e afins), sem controle (C0,
 * C1) e sem marca que inverte ou esconde texto. Sobram as quebras.
 */
export function sanitizeTerminal(text: string): string {
  return text
    .replace(/(?:\u001b\]|\u009d)[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?/g, "")
    .replace(/(?:\u001b[PX^_]|[\u0090\u0098\u009e\u009f])[^\u001b\u009c]*(?:\u001b\\|\u009c)?/g, "")
    .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]?/g, "")
    .replace(/\u001b[ -/]*[0-~]?/g, "")
    .replace(/\t/g, "  ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff]/g, "");
}
export const oneLine = (text: string): string => sanitizeTerminal(text.replace(/\s*\n\s*/g, " ")).trim();

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
const COMBINING = /\p{M}/u;
const cellWidth = (ch: string): number => (ch < "\u0300" ? 1 : COMBINING.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1);

/** Quebra uma linha na largura em células, de preferência no espaço. */
export function wrapCells(line: string, width: number): string[] {
  const out: string[] = [];
  let current = "";
  let cells = 0;
  for (const ch of line) {
    const w = cellWidth(ch);
    if (cells + w > width && current) {
      const space = ch === " " ? -1 : current.lastIndexOf(" ");
      const rest = space > current.length / 2 ? current.slice(space + 1) : "";
      out.push(rest ? current.slice(0, space) : current);
      current = rest;
      cells = [...rest].reduce((sum, c) => sum + cellWidth(c), 0);
      if (ch === " " && !rest) continue;
    }
    current += ch;
    cells += w;
  }
  out.push(current);
  return out;
}
/** Corta na largura com reticências (texto sem estilo). */
export const fit = (line: string, width: number): string => {
  // Só o começo interessa: a tarefa de um agente tem milhares de letras e a linha, cem.
  if (line.length > width * 4 + 64) line = line.slice(0, width * 4 + 64);
  const [first, ...rest] = wrapCells(line, Math.max(1, width));
  if (!rest.length) return first;
  return `${wrapCells(line, Math.max(1, width - 1))[0]}…`;
};

/** O mesmo corte com reticências para linha já colorida; sem cor na entrada, nenhuma na saída. */
export function clip(line: string, width: number): string {
  if (visibleWidth(line) <= width) return line;
  return line.includes("\x1b") ? `${truncateVisible(line, Math.max(0, width - 1))}…` : fit(line, width);
}

/** Texto à esquerda e à direita na mesma linha; faltando espaço, a direita sai. */
export function spread(left: string, right: string, width: number): string {
  const space = width - visibleWidth(left) - visibleWidth(right);
  return space >= 2 ? `${left}${" ".repeat(space)}${right}` : clip(left, width);
}

/** Quebra o rodapé entre atalhos, nunca no meio de um. */
export function wrapItems(items: string[], width: number): string[] {
  const lines: string[] = [];
  for (const item of items) {
    const last = lines[lines.length - 1];
    if (last !== undefined && visibleWidth(last) + 3 + visibleWidth(item) <= width) lines[lines.length - 1] = `${last} · ${item}`;
    else lines.push(item);
  }
  return lines;
}
