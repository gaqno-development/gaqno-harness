import { SPINNER } from "./tui.js";

/**
 * Arte e movimento do terminal: logo ASCII, tela de loading (splash)
 * e spinner de operação. Tudo em stderr ou na TUI — o stdout dos
 * comandos continua limpo pra pipe.
 */
export const LOGO = [
  " ██████╗  █████╗  ██████╗ ███╗   ██╗ ██████╗ ",
  "██╔════╝ ██╔══██╗██╔═══██╗████╗  ██║██╔═══██╗",
  "██║  ███╗███████║██║   ██║██╔██╗ ██║██║   ██║",
  "██║   ██║██╔══██║██║▄▄ ██║██║╚██╗██║██║   ██║",
  "╚██████╔╝██║  ██║╚██████╔╝██║ ╚████║╚██████╔╝",
  " ╚═════╝ ╚═╝  ╚═╝ ╚══▀▀═╝ ╚═╝  ╚═══╝ ╚═════╝ ",
].join("\n");

export const TAGLINE = "H A R N E S S · o fluxo do office em CLI";

export function splashFrame(frame: number, label: string): string {
  const spin = SPINNER[frame % SPINNER.length];
  return `\n${LOGO}\n\n  ${TAGLINE}\n\n  ${spin} ${label}`;
}

/**
 * Tela de loading: mostra o logo com spinner enquanto `work` roda
 * (mínimo de 900ms pra arte ser vista; some sozinha no fim). Só em
 * TTY — em pipe, nem aparece.
 */
export async function withSplash<T>(label: string, work: () => Promise<T>): Promise<T> {
  if (!process.stdout.isTTY) return work();
  let frame = 0;
  process.stdout.write("\x1b[?25l");
  const draw = () => process.stdout.write("\x1b[H\x1b[2J" + splashFrame(frame++, label));
  draw();
  const timer = setInterval(draw, 90);
  const started = Date.now();
  try {
    const result = await work();
    const remaining = 900 - (Date.now() - started);
    if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
    return result;
  } finally {
    clearInterval(timer);
    process.stdout.write("\x1b[2J\x1b[H\x1b[?25h");
  }
}

/** Spinner de operação no stderr (o stdout fica pro resultado). Retorna a função de parar. */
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
