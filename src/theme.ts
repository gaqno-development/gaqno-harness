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
export const selected = wrap("48;5;24;38;5;255"); // fundo azul profundo, texto claro

/** Barra de progresso colorida pela fração: âmbar < 50%, azul até fechar, verde em 100%. */
export function progressBarColored(okCount: number, total: number, width = 16): string {
  if (total === 0) return faint("░".repeat(width));
  const filled = Math.round((okCount / total) * width);
  const paint = okCount >= total ? ok : okCount / total >= 0.5 ? accent : warn;
  return paint("█".repeat(filled)) + faint("░".repeat(width - filled));
}

/** Barra de uso (RAM): verde < 70%, âmbar < 90%, vermelho acima. */
export function usageBar(used: number, total: number, width = 12): string {
  if (total <= 0) return faint("░".repeat(width));
  const ratio = used / total;
  const filled = Math.min(width, Math.round(ratio * width));
  const paint = ratio >= 0.9 ? danger : ratio >= 0.7 ? warn : ok;
  return paint("█".repeat(filled)) + faint("░".repeat(width - filled));
}

const ANSI = /\x1b\[[0-9;]*m/g;
export function visibleWidth(text: string): number {
  return [...text.replace(ANSI, "")].length;
}

/** Corta o texto na largura visível dada, preservando os códigos ANSI já abertos e fechando a cor no fim. */
export function truncateVisible(text: string, width: number): string {
  if (visibleWidth(text) <= width) return text;
  let out = "";
  let count = 0;
  let i = 0;
  while (i < text.length && count < width) {
    const ansi = /^\x1b\[[0-9;]*m/.exec(text.slice(i));
    if (ansi) {
      out += ansi[0];
      i += ansi[0].length;
      continue;
    }
    out += text[i];
    i++;
    count++;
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
