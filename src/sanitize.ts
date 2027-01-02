const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}/gu;

const mark = (ch: string) => `⟨U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;

export function cleanText(text: string): string {
  return text.replace(HIDDEN, (ch) => (ch === "\n" ? ch : ch === "\t" ? "    " : mark(ch)));
}

export function cleanLine(text: string): string {
  return cleanText(text).replace(/\n/g, "⏎");
}

export function hiddenCount(text: string): number {
  return (text.match(HIDDEN) ?? []).filter((ch) => ch !== "\n" && ch !== "\t").length;
}
