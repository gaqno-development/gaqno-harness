import { accent, bold, dim, gradientText } from "./theme.js";
import { SPINNER } from "./tui.js";

/**
 * Arte e movimento do terminal: logo ASCII, tela de loading (splash)
 * e spinner de operação. Tudo em stderr ou na TUI — o stdout dos
 * comandos continua limpo pra pipe.
 */
// Logo em ASCII puro (sem box-drawing): fonte de terminal que não tem
// os glifos ╗/╔/═ renderiza o logo como blocos sólidos — ilegível.
// Estas letras usam só caracteres que qualquer fonte monospace tem.
export const LOGO = [
  "  ____    _     ___   _   _   ___  ",
  " / ___|  / \\   / _ \\ | \\ | | / _ \\ ",
  "| |  _  / _ \\ | | | ||  \\| || | | |",
  "| |_| |/ ___ \\| |_| || |\\  || |_| |",
  " \\____/_/   \\_\\\\__\\_\\|_| \\_| \\___/ ",
].join("\n");

export const TAGLINE = "H A R N E S S · o fluxo do office em CLI";

export function splashFrame(frame: number, label: string): string {
  const spin = SPINNER[frame % SPINNER.length];
  const logo = LOGO.split("\n").map((line) => gradientText(line, frame)).join("\n");
  return `\n${logo}\n\n  ${bold(TAGLINE)}\n\n  ${accent(spin)} ${dim(label)}`;
}

/**
 * Frames do loading DENTRO da tela atual (quem chama controla a tela
 * alternativa): redesenha no lugar com cursor-home + apaga-abaixo,
 * nunca empilha quadro novo no scrollback. Trabalho que termina antes de
 * `after` não mostra nada: logo que só pisca atrapalha.
 */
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

/**
 * Tela de loading standalone: entra na tela alternativa (some do
 * scrollback ao sair), mostra o logo com spinner enquanto `work`
 * roda e devolve o terminal como estava. Só em TTY.
 */
export async function withSplash<T>(label: string, work: () => Promise<T>): Promise<T> {
  if (!process.stdout.isTTY) return work();
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  try {
    return await splashFrames(label, work);
  } finally {
    process.stdout.write("\x1b[?25h\x1b[?1049l");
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
