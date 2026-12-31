/**
 * Texto vindo do agente é dado não confiável. Escape, controle, bidi,
 * largura zero e espaço falso viram marca visível (⟨U+202E⟩) em vez de
 * sumir: apagar em silêncio faria a tela mostrar um comando diferente do
 * que vai rodar. Só quebra de linha e tab passam (tab vira 4 espaços).
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}/gu;

const mark = (ch: string) => `⟨U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;

export function cleanText(text: string): string {
  return text.replace(HIDDEN, (ch) => (ch === "\n" ? ch : ch === "\t" ? "    " : mark(ch)));
}

/** Versão de uma linha só, para nomes e rótulos. */
export function cleanLine(text: string): string {
  return cleanText(text).replace(/\n/g, "⏎");
}

export function hiddenCount(text: string): number {
  return (text.match(HIDDEN) ?? []).filter((ch) => ch !== "\n" && ch !== "\t").length;
}
