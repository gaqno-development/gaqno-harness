import { colorEnabled } from "../theme.js";

const TRACK = "\x1b[22;38;5;61m";
const LIGHT = "\x1b[1;38;5;75m";
const END = "\x1b[0m";
const LIGHT_SIZE = 3;
const PAINTED = /\x1b\[22;38;5;61m([^\x1b]*)\x1b\[1;38;5;75m([^\x1b]*)\x1b\[22;38;5;61m([^\x1b]*)\x1b\[0m/g;

export function glow(text: string, frame: number): string {
  if (!colorEnabled()) return text;
  const chars = [...text];
  const head = frame % (chars.length + LIGHT_SIZE);
  const part = (from: number, to?: number) => chars.slice(Math.max(0, from), to).join("");
  return `${TRACK}${part(0, Math.max(0, head - LIGHT_SIZE))}${LIGHT}${part(head - LIGHT_SIZE, head)}${TRACK}${part(head)}${END}`;
}

export const moveGlow = (line: string, frame: number): string => line.replace(PAINTED, (_, before: string, lit: string, after: string) => glow(before + lit + after, frame));
