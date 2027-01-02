import { accent } from "../theme.js";
import { PULSE, SPINNER } from "./format.js";
import { moveGlow } from "./glow.js";

export const STEP_MS = 100;
const PULSE_STEPS = 3;

export const clockFrame = (now: number): number => Math.floor(now / STEP_MS);
export const spinnerAt = (frame: number): string => SPINNER[frame % SPINNER.length];
export const pulseAt = (frame: number): string => PULSE[Math.floor(frame / PULSE_STEPS) % PULSE.length];

const colored = (glyphs: string[]): RegExp | undefined => {
  const [open, close] = accent("·").split("·");
  return open ? new RegExp(`${open.replace(/[\x1b[]/g, "\\$&")}([${glyphs.join("")}])${close.replace(/[\x1b[]/g, "\\$&")}`, "g") : undefined;
};

export function animateLines(lines: string[], frame: number): Map<number, string> {
  const changed = new Map<number, string>();
  const spin = colored(SPINNER);
  const pulse = colored(PULSE);
  if (!spin || !pulse) return changed;
  lines.forEach((line, i) => {
    if (!line.includes("\x1b")) return;
    const next = moveGlow(line, frame).replace(spin, accent(spinnerAt(frame))).replace(pulse, accent(pulseAt(frame)));
    if (next !== line) changed.set(i, next);
  });
  return changed;
}
