/**
 * Sistema visual do terminal: cores ANSI 256 na identidade da marca
 * (azul Gaqno), tipografia (negrito/apagado) e medição de largura
 * visível. Cor SÓ em TTY de verdade: NO_COLOR, TERM=dumb ou pipe
 * desligam tudo e a saída volta a ser texto puro (logs e testes
 * continuam limpos).
 */
let enabled = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== "dumb";

export function setColorEnabled(value: boolean): void {
  enabled = value;
}
export function colorEnabled(): boolean {
  return enabled;
}

const wrap = (code: string) => (text: string) => (enabled ? `\x1b[${code}m${text}\x1b[0m` : text);

export const accent = wrap("38;5;27"); // azul da marca
export const accentSoft = wrap("38;5;75");
export const ok = wrap("38;5;42");
export const warn = wrap("38;5;214");
export const danger = wrap("38;5;203");
export const muted = wrap("38;5;245");
export const faint = wrap("38;5;240");
export const bold = wrap("1");
export const dim = wrap("2");
export const italic = wrap("3");

const SELECTED = "\x1b[48;5;24;38;5;255m"; // fundo azul profundo, texto claro
/** Linha selecionada: cada reset interno (célula colorida) reabre o fundo, senão o azul morre na primeira cor. */
export function selected(text: string): string {
  return enabled ? `${SELECTED}${text.replaceAll("\x1b[0m", `\x1b[0m${SELECTED}`)}\x1b[0m` : text;
}

const EIGHTHS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];

/** Barra com precisão de 1/8 de célula: o preenchimento anda suave, sem saltos de bloco inteiro. */
export function fractionalBar(filled: number, width: number): string {
  const clamped = Math.max(0, Math.min(width, filled));
  const full = Math.floor(clamped);
  const frac = Math.round((clamped - full) * 8);
  let bar = "█".repeat(full);
  let used = full;
  if (frac === 8) {
    bar += "█";
    used += 1;
  } else if (frac > 0) {
    bar += EIGHTHS[frac];
    used += 1;
  }
  return bar + "░".repeat(Math.max(0, width - used));
}

/** Barra de progresso colorida pela fração: âmbar < 50%, azul até fechar, verde em 100%. */
export function progressBarColored(okCount: number, total: number, width = 16): string {
  if (total === 0) return faint("░".repeat(width));
  const cells = fractionalBar((okCount / total) * width, width);
  const filledLen = Math.min(width, Math.ceil((okCount / total) * width));
  const paint = okCount >= total ? ok : okCount / total >= 0.5 ? accent : warn;
  return paint(cells.slice(0, filledLen)) + faint(cells.slice(filledLen));
}

const SPARKS = "▁▂▃▄▅▆▇█";

/** Sparkline: a série viram bloquinhos verticais (tendência num relance). */
export function sparkline(values: number[]): string {
  if (!values.length) return "";
  const max = Math.max(...values, 1);
  return values.map((v) => SPARKS[Math.min(7, Math.floor((v / max) * 7.99))]).join("");
}

type Rgb = [number, number, number];
/** As pontas do gradiente são o `accent` e o `accentSoft`: o logo usa as cores do resto da tela. */
const BRAND: Rgb = [0, 95, 255];
const BRAND_SOFT: Rgb = [95, 175, 255];
const SHINE: Rgb = [215, 235, 255];
/** Os mesmos tons para terminal de 256 cores. */
const BRAND_256 = [27, 33, 75];
const SHINE_256 = 153;
const SHINE_RADIUS = 3;

const trueColor = (): boolean => /truecolor|24bit/i.test(process.env.COLORTERM ?? "");
const mix = (from: Rgb, to: Rgb, amount: number): Rgb => from.map((v, i) => Math.round(v + (to[i] - v) * amount)) as Rgb;

/** A cor de um ponto do gradiente: `at` e `glow` vão de 0 a 1. */
function gradientCode(at: number, glow: number): string {
  if (trueColor()) return `38;2;${mix(mix(BRAND, BRAND_SOFT, at), SHINE, glow).join(";")}`;
  return `38;5;${glow > 0.5 ? SHINE_256 : BRAND_256[Math.min(BRAND_256.length - 1, Math.floor(at * BRAND_256.length))]}`;
}

/** Texto com o azul da marca clareando uma única vez, da esquerda para a direita. `shine` é a coluna do brilho. */
export function gradientText(text: string, shine?: number): string {
  if (!enabled) return text;
  const chars = [...text];
  const last = Math.max(1, chars.length - 1);
  const glowAt = (i: number) => (shine === undefined ? 0 : Math.max(0, 1 - Math.abs(i - shine) / SHINE_RADIUS));
  return chars.map((ch, i) => (ch === " " ? ch : `\x1b[${gradientCode(i / last, glowAt(i))}m${ch}`)).join("") + "\x1b[0m";
}

/** Barra de uso (RAM): verde < 70%, âmbar < 90%, vermelho acima. */
export function usageBar(used: number, total: number, width = 12): string {
  if (total <= 0) return faint("░".repeat(width));
  const ratio = used / total;
  const cells = fractionalBar(ratio * width, width);
  const filledLen = Math.min(width, Math.ceil(ratio * width));
  const paint = ratio >= 0.9 ? danger : ratio >= 0.7 ? warn : ok;
  return paint(cells.slice(0, filledLen)) + faint(cells.slice(filledLen));
}

const ANSI = /\x1b\[[0-9;]*m/g;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}\p{Cc}]+$/u;
// Emoji (por padrão ou pedido com VS16) e os blocos East Asian Wide/Fullwidth.
const WIDE =
  /\p{Emoji_Presentation}|\uFE0F|[\u1100-\u115F\u2E80-\u303E\u3041-\uA4CF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]/u;

/** Células que um grafema ocupa no terminal: 0 (combinante solto), 1 ou 2 (emoji, CJK). */
function cellWidth(grapheme: string): number {
  return ZERO_WIDTH.test(grapheme) ? 0 : WIDE.test(grapheme) ? 2 : 1;
}

/**
 * Texto em que cada caractere ocupa uma célula: latim com acento já composto,
 * pontuação, setas, molduras, blocos e o spinner. É quase tudo que a tela
 * mostra, e segmentar grafemas dela a cada quadro era o maior gasto do redesenho.
 */
const SINGLE = /^[\x20-\x7e\xa1-\xac\xae-\u02ff\u2010-\u2027\u2030-\u205e\u2190-\u22ff\u2500-\u25fc\u25ff\u2800-\u28ff]*$/;

export function visibleWidth(text: string): number {
  const plain = text.includes("\x1b") ? text.replace(ANSI, "") : text;
  if (SINGLE.test(plain)) return plain.length;
  let width = 0;
  for (const { segment } of graphemes.segment(plain)) width += cellWidth(segment);
  return width;
}

/** Corta o texto na largura visível dada, preservando os códigos ANSI já abertos e fechando a cor no fim. */
export function truncateVisible(text: string, width: number): string {
  if (visibleWidth(text) <= width) return text;
  let out = "";
  let count = 0;
  for (const part of text.split(/(\x1b\[[0-9;]*m)/)) {
    if (part.startsWith("\x1b[")) {
      out += part;
      continue;
    }
    if (SINGLE.test(part)) {
      if (count + part.length > width) return `${out}${part.slice(0, width - count)}\x1b[0m`;
      out += part;
      count += part.length;
      continue;
    }
    for (const { segment } of graphemes.segment(part)) {
      count += cellWidth(segment);
      if (count > width) return out + "\x1b[0m";
      out += segment;
    }
  }
  return out + "\x1b[0m";
}

/** Alinha à esquerda pela largura VISÍVEL (ignora os códigos ANSI). */
export function padEndVisible(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}

/** Cabeçalho de seção: título em negrito + régua até a largura dada. */
export function sectionTitle(title: string, width = 64): string {
  const rule = "─".repeat(Math.max(0, width - visibleWidth(title) - 1));
  return `${bold(title)} ${faint(rule)}`;
}

/** Ponto de status: verde ok, vermelho falha, âmbar em andamento. */
export function statusDot(state: "ok" | "fail" | "running"): string {
  return state === "ok" ? ok("●") : state === "fail" ? danger("●") : warn("●");
}
