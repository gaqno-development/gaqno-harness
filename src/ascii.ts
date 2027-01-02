import { accent, dim, muted } from "./theme.js";
import { SPINNER } from "./tui.js";
import { compactLogoLines, LOGO_WIDTH, logoLines } from "./tui/logo.js";

/**
 * Movimento do terminal: tela de loading (splash) e spinner de operação.
 * Tudo em stderr ou na TUI: o stdout dos comandos continua limpo pra pipe.
 */
export const TAGLINE = "o fluxo do office em CLI";

/** O brilho atravessa o logo e some por um tempo antes de voltar. */
const SHINE_CYCLE = 44;

export function splashFrame(frame: number, label: string, columns = process.stdout.columns || 80): string {
  const logo = columns > LOGO_WIDTH ? logoLines : compactLogoLines;
  return `\n${logo(frame % SHINE_CYCLE).join("\n")}\n\n ${muted(TAGLINE)}\n\n ${accent(SPINNER[frame % SPINNER.length])} ${dim(label)}`;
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
