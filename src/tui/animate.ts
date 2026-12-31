import { accent } from "../theme.js";
import { PULSE, SPINNER } from "./format.js";

/** O passo de toda animação: o quadro sai do relógio, então redesenhar mais cedo ou mais tarde não a faz pular. */
export const STEP_MS = 100;
/** O pulso gira mais devagar que o spinner: é sinal de vida, não de espera. */
const PULSE_STEPS = 3;

export const clockFrame = (now: number): number => Math.floor(now / STEP_MS);
export const spinnerAt = (frame: number): string => SPINNER[frame % SPINNER.length];
export const pulseAt = (frame: number): string => PULSE[Math.floor(frame / PULSE_STEPS) % PULSE.length];

const colored = (glyphs: string[]): RegExp | undefined => {
  const [open, close] = accent("·").split("·");
  // Só a marca que o harness pintou anda: o mesmo caractere no texto de um agente fica quieto. Sem cor, nada anda.
  return open ? new RegExp(`${open.replace(/[\x1b[]/g, "\\$&")}([${glyphs.join("")}])${close.replace(/[\x1b[]/g, "\\$&")}`, "g") : undefined;
};

/**
 * Avança as marcas em movimento de um quadro já desenhado e devolve as linhas
 * que mudaram. Custa uma troca de texto por linha, contra montar a tela toda.
 */
export function animateLines(lines: string[], frame: number): Map<number, string> {
  const changed = new Map<number, string>();
  const spin = colored(SPINNER);
  const pulse = colored(PULSE);
  if (!spin || !pulse) return changed;
  lines.forEach((line, i) => {
    if (!line.includes("\x1b")) return;
    const next = line.replace(spin, accent(spinnerAt(frame))).replace(pulse, accent(pulseAt(frame)));
    if (next !== line) changed.set(i, next);
  });
  return changed;
}
