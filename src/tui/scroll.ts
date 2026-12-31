/**
 * Rolagem e quebra de linha das telas com texto longo, em funções puras:
 * nada aqui conhece view, mode ou TTY. Quem desenha chama `scrollWindow`
 * a cada quadro e guarda o `scroll` devolvido; quem recebe tecla chama
 * `scrollKey` com esse mesmo valor.
 */
export interface ScrollState {
  /** Primeira linha visível. Sem valor = posição padrão (o fim, se a tela segue o fim; senão o topo). */
  top?: number;
  /** Medidas do último quadro: linhas por página e maior `top` possível. */
  page: number;
  max: number;
}

export const initialScroll = (): ScrollState => ({ page: 20, max: 0 });

/** Aplica uma tecla de rolagem. Devolve undefined quando a tecla não é de rolagem. */
export function scrollKey(scroll: ScrollState, key: string, follow: boolean): ScrollState | undefined {
  const current = Math.min(scroll.top ?? (follow ? scroll.max : 0), scroll.max);
  const targets: Record<string, number> = {
    "\u001b[A": current - 1,
    "\u001b[B": current + 1,
    "\u001b[5~": current - scroll.page,
    "\u001b[6~": current + scroll.page,
    "\u001b[H": 0,
    "\u001b[F": scroll.max,
  };
  if (!(key in targets)) return undefined;
  const top = Math.max(0, Math.min(scroll.max, targets[key]));
  // Chegar ao fim de uma tela que segue o fim retoma o seguimento.
  return { ...scroll, top: follow && top >= scroll.max ? undefined : top };
}

/** Recorta a janela visível e devolve o scroll medido pra próxima tecla. */
export function scrollWindow(lines: string[], scroll: ScrollState, page: number, follow: boolean): { visible: string[]; scroll: ScrollState; paused: boolean; position: string } {
  const max = Math.max(0, lines.length - page);
  const top = Math.min(scroll.top ?? (follow ? max : 0), max);
  return {
    visible: lines.slice(top, top + page),
    scroll: { ...scroll, page, max },
    paused: follow && scroll.top !== undefined,
    position: max ? `linhas ${top + 1}-${Math.min(lines.length, top + page)} de ${lines.length}` : "",
  };
}

const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]?/g;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
const ZERO_WIDTH = /[\p{Mn}\p{Me}\u200b-\u200d\ufe0f]/u;
const WIDE = /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60]/u;

/** Células que o caractere ocupa no terminal. */
function cells(ch: string): number {
  if (ch < "\u0300") return 1;
  return ZERO_WIDTH.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;
}

/**
 * Quebra o texto na largura dada, por palavra quando há espaço e no limite
 * quando não há. Tira ANSI e controles: saída de comando não pode mover o
 * cursor nem limpar a tela no meio do quadro.
 */
export function wrapText(text: string, width: number): string[] {
  const limit = Math.max(2, width);
  const clean = text.replace(ESCAPES, "").replace(/\r\n/g, "\n").replace(CONTROLS, "").replace(/\t/g, "  ");
  const out: string[] = [];
  for (const line of clean.split("\n")) {
    if (line.length <= limit && /^[\x20-\x7e]*$/.test(line)) {
      out.push(line);
      continue;
    }
    const chars = [...line];
    let start = 0;
    let used = 0;
    let space = -1;
    for (let i = 0; i < chars.length; i++) {
      const size = cells(chars[i]);
      if (used + size > limit) {
        const end = chars[i] === " " ? i : space > start ? space : i;
        out.push(chars.slice(start, end).join(""));
        // O espaço onde a linha quebrou é o único caractere que some.
        start = chars[end] === " " ? end + 1 : end;
        used = chars.slice(start, i).reduce((sum, ch) => sum + cells(ch), 0);
        space = -1;
        if (start > i) continue;
      }
      if (chars[i] === " ") space = i;
      used += size;
    }
    out.push(chars.slice(start).join(""));
  }
  return out;
}
