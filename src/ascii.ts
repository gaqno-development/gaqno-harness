import { accent, dim, muted } from "./theme.js";
import { SPINNER } from "./tui.js";
import { compactLogoLines, LOGO_WIDTH, logoLines } from "./tui/logo.js";

export const TAGLINE = "o fluxo do office em CLI";

const SHINE_CYCLE = 44;

export function splashFrame(frame: number, label: string, columns = process.stdout.columns || 80): string {
  const logo = columns > LOGO_WIDTH ? logoLines : compactLogoLines;
  return `\n${logo(frame % SHINE_CYCLE).join("\n")}\n\n ${muted(TAGLINE)}\n\n ${accent(SPINNER[frame % SPINNER.length])} ${dim(label)}`;
}

export async function splashFrames<T>(label: string, work: () => Promise<T>, after = 0): Promise<T> {
  let frame = 0;
  const started = Date.now();
  const draw = () => Date.now() - started >= after && process.stdout.write("\x1b[H" + splashFrame(frame++, label) + "\x1b[J");
  draw();
  const timer = setInterval(draw, 90);
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

export async function withSplash<T>(label: string, work: () => Promise<T>): Promise<T> {
  if (!process.stdout.isTTY) return work();
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  try {
    return await splashFrames(label, work);
  } finally {
    process.stdout.write("\x1b[?25h\x1b[?1049l");
  }
}

export function startSpinner(label: string): () => void {
  if (!process.stderr.isTTY) return () => {};
  let frame = 0;
  const draw = () => process.stderr.write(`\r\x1b[K${SPINNER[frame++ % SPINNER.length]} ${label}`);
  draw();
  const timer = setInterval(draw, 90);
  return () => {
    clearInterval(timer);
    process.stderr.write("\r\x1b[K");
  };
}
