import { accentSoft, bold, faint, italic, muted, padEndVisible, visibleWidth } from "../theme.js";
import { sanitizeTerminal, wrapCells } from "./text.js";

type Style = (text: string) => string;
const plain: Style = (text) => text;

const INLINE = /`([^`]+)`|\*\*(?=\S)(.+?)(?<=\S)\*\*|(?<![\w*])\*(?=[^\s*])([^*]+?)(?<=\S)\*(?![\w*])|\[([^\]]+)\]\((https?:[^)\s]+)\)/g;

/** Tira as marcas de `código`, **negrito**, *itálico* e [link](url), guardando o estilo de cada trecho. */
function inline(text: string, base: Style = plain): { text: string; style: Style }[] {
  const spans: { text: string; style: Style }[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) spans.push({ text: text.slice(at, m.index), style: base });
    if (m[1] !== undefined) spans.push({ text: m[1], style: accentSoft });
    else if (m[2] !== undefined) spans.push(...inline(m[2], bold));
    else if (m[3] !== undefined) spans.push({ text: m[3], style: italic });
    else spans.push({ text: m[4], style: base }, { text: ` (${m[5]})`, style: muted });
    at = m.index + m[0].length;
  }
  if (at < text.length) spans.push({ text: text.slice(at), style: base });
  return spans;
}

/** Quebra na largura com os estilos já aplicados: a conta é feita no texto sem as marcas. */
function wrapInline(text: string, width: number, base: Style = plain): string[] {
  const chars = inline(text, base).flatMap((span) => [...span.text].map((ch) => ({ ch, style: span.style })));
  let at = 0;
  return wrapCells(chars.map((c) => c.ch).join(""), width).map((line) => {
    let out = "";
    let run = "";
    let style: Style = plain;
    for (const ch of line) {
      while (at < chars.length - 1 && chars[at].ch !== ch) at++; // o espaço da quebra não volta na linha
      const next = chars[at]?.style ?? plain;
      if (next !== style) {
        out += run && style(run);
        run = "";
        style = next;
      }
      run += ch;
      at++;
    }
    return out + (run && style(run));
  });
}

const TABLE_ROW = /^\s*\|(.*)\|\s*$/;
const TABLE_RULE = /^\s*\|[\s:|-]+\|\s*$/;
const MIN_CELL = 8;
const cells = (line: string): string[] => TABLE_ROW.exec(line)![1].split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

/** Tabela com colunas alinhadas; a mais larga cede espaço até caber, quebrando dentro da célula. */
function tableLines(rows: string[][], width: number): string[] {
  const count = Math.max(...rows.map((r) => r.length));
  const natural = (text: string) => visibleWidth(inline(text).map((s) => s.text).join(""));
  const widths = Array.from({ length: count }, (_, c) => Math.max(1, ...rows.map((r) => natural(r[c] ?? ""))));
  const room = width - (count - 1) * 3;
  while (widths.reduce((a, b) => a + b, 0) > room) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest] <= MIN_CELL) return rows.flatMap((r) => wrapInline(r.join(" · "), width)); // não há coluna que caiba
    widths[widest]--;
  }
  return rows.flatMap((row, r) => {
    const wrapped = widths.map((w, c) => wrapInline(row[c] ?? "", w, r === 0 ? bold : plain));
    const lines = Array.from({ length: Math.max(...wrapped.map((w) => w.length)) }, (_, i) =>
      wrapped.map((w, c) => padEndVisible(w[i] ?? "", widths[c])).join(faint(" │ ")).trimEnd(),
    );
    return r === 0 ? [...lines, faint(widths.map((w) => "─".repeat(w)).join("─┼─"))] : lines;
  });
}

/** O markdown das respostas em linhas de terminal: sem as marcas, com recuo alinhado em lista e tabela em colunas. */
export function markdownLines(text: string, width: number): string[] {
  const source = sanitizeTerminal(text).trim().split("\n");
  const out: string[] = [];
  let fence = false;
  for (let i = 0; i < source.length; i++) {
    const line = source[i].trimEnd();
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) {
      out.push(...wrapCells(line, Math.max(2, width - 2)).map((l) => `  ${accentSoft(l)}`));
      continue;
    }
    if (!line.trim()) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      continue;
    }
    if (TABLE_ROW.test(line) && TABLE_RULE.test(source[i + 1] ?? "")) {
      const rows = [cells(line)];
      for (i += 2; i < source.length && TABLE_ROW.test(source[i]); i++) rows.push(cells(source[i]));
      i--;
      out.push(...tableLines(rows, width));
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      out.push(...wrapInline(heading[1], width, bold));
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push(faint("─".repeat(Math.min(width, 40))));
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      out.push(...wrapInline(quote[1], Math.max(2, width - 2), muted).map((l) => `${faint("▎")} ${l}`));
      continue;
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    const lead = item ? `${item[1]}${/\d/.test(item[2]) ? item[2] : "-"} ` : /^\s*/.exec(line)![0];
    const indent = Math.min(lead.length, Math.floor(width / 2));
    wrapInline(item ? item[3] : line.trimStart(), Math.max(2, width - indent)).forEach((l, n) => out.push((n === 0 ? lead.slice(-indent || lead.length) : " ".repeat(indent)) + l));
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
}
