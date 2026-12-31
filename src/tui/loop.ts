import { emitKeypressEvents } from "node:readline";
import { boardRows, sortRows } from "../board.js";
import { truncateVisible } from "../theme.js";
import type { LiveHub } from "../live.js";
import { decorateScreen, initialLiveUi, liveKey, type LiveScreen } from "./live-ui.js";
import { renderTui } from "./render.js";
import { applyKey, initialTuiState, normalizeKey, type ChatEntry, type TuiData } from "./state.js";

/** Os índices das linhas que mudaram entre dois frames — o redraw escreve só elas. */
export function diffLines(prev: string[], next: string[]): number[] {
  const changed: number[] = [];
  for (let i = 0; i < Math.max(prev.length, next.length); i++) {
    if (prev[i] !== next[i]) changed.push(i);
  }
  return changed;
}

/**
 * Prepara o frame pro redraw no lugar: trunca cada linha na largura
 * do terminal e fecha com ESC[K (apaga até o fim da linha). Sem o
 * ESC[K, quando a linha nova é mais curta que a do frame anterior, o
 * resto da antiga fica vazando na tela — foi o que o print do Gabriel
 * mostrou ("desenvolvimentoto", cabeçalhos sobrepostos).
 */
export function frameLines(content: string, cols: number): string {
  return content
    .split("\n")
    .map((line) => truncateVisible(line, cols) + "\x1b[K")
    .join("\n");
}

/** Loop da TUI: só roda com TTY de verdade; quem chama decide o fallback. */
export type CommandResult = { output: string } | { interactive: true; run: () => Promise<string> };

export async function runTui(
  load: (view: { detailKey?: string }) => Promise<TuiData>,
  opts?: {
    onMaestro?: (message: string, history: ChatEntry[]) => Promise<string>;
    onCommand?: (line: string) => Promise<CommandResult>;
    onCancel?: (epicKey: string) => Promise<string>;
    live?: LiveHub;
  },
): Promise<void> {
  let state = initialTuiState();
  const stdin = process.stdin;
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  const { splashFrames } = await import("../ascii.js");
  let data = await splashFrames("carregando épicos, agentes e tracker…", () => load({}));
  stdin.setRawMode?.(true);
  stdin.resume();
  emitKeypressEvents(stdin);

  let lastFrame: string[] | null = null;
  let forceFull = true;
  let lastViewKey = "";
  let liveUi = initialLiveUi();
  const hub = opts?.live;
  const liveScreen = (h: LiveHub): LiveScreen => ({ hub: h, state, records: data.records, size: { width: process.stdout.columns || 120, height: process.stdout.rows || 30 } });
  const draw = () => {
    state = { ...state, frame: state.frame + 1 };
    const cols = process.stdout.columns || 120; // 0 (PTY sem tamanho) também cai no padrão — senão toda linha trunca pra ""
    const screen = renderTui(data, state, Date.now(), cols);
    const content = frameLines(hub ? decorateScreen(screen, liveUi, liveScreen(hub)) : screen, cols);
    const lines = content.split("\n");
    const viewKey = `${state.view}:${state.detailKey ?? ""}:${liveUi.permission.open}:${Boolean(hub?.pending().length)}`;
    if (forceFull || !lastFrame || viewKey !== lastViewKey) {
      process.stdout.write("\x1b[2J\x1b[H" + content + "\x1b[J");
      forceFull = false;
    } else {
      // Redraw por diferença: só as linhas que mudaram são reescritas —
      // sem flicker e com uma fração dos bytes a cada segundo.
      let out = "";
      for (const i of diffLines(lastFrame, lines)) {
        out += `\x1b[${i + 1};1H` + (lines[i] ?? "\x1b[K");
      }
      if (out) process.stdout.write(out + `\x1b[${lines.length + 1};1H`);
    }
    lastFrame = lines;
    lastViewKey = viewKey;
  };
  const reload = async () => {
    // Um tick ruim (spawn que falha, tracker que cai) nunca derruba a
    // TUI: mantém o último quadro bom e tenta de novo no próximo tick.
    try {
      data = await load({ detailKey: state.view === "detail" || state.view === "thinking" ? state.detailKey : undefined });
    } catch {
      // quadro anterior preservado
    }
  };
  const onResize = () => {
    forceFull = true;
    draw();
  };
  process.stdout.on("resize", onResize);
  const timer = setInterval(async () => {
    if (!state.paused && state.mode !== "input" && state.mode !== "command") await reload();
    draw();
  }, 1_000);

  let suspended = false;
  const offLive = hub?.onChange(() => {
    if (!suspended) draw();
  });

  await new Promise<void>((resolve) => {
    stdin.on("keypress", async (_str, key: { sequence?: string; name?: string; ctrl?: boolean }) => {
      const seq = normalizeKey(key.sequence ?? "", key);
      const taken = hub && liveKey(liveUi, seq, liveScreen(hub));
      if (taken) {
        liveUi = taken;
        draw();
        return;
      }
      liveUi = { ...liveUi, notice: undefined };
      const sortedKeys = sortRows(boardRows(data.records, data.epics), state.sortKey, state.sortDir).map((r) => r.key);
      const result = applyKey(state, seq, sortedKeys);
      state = result.state;
      if (result.submit) {
        const message = result.submit;
        draw();
        const reply = opts?.onMaestro
          ? await opts.onMaestro(message, state.chat).catch((err) => `⚠ ${(err as Error).message}`)
          : "O Maestro não está ligado neste contexto.";
        // Só sai de "thinking": se a pessoa já digita outra coisa, trocar o modo
        // faria o resto do texto virar atalho.
        state = { ...state, mode: state.mode === "thinking" ? "nav" : state.mode, chat: [...state.chat, { role: "maestro", text: reply }] };
        await reload();
      } else if (result.command) {
        const line = result.command;
        draw();
        let output = "Comandos não estão ligados neste contexto.";
        if (opts?.onCommand) {
          const res = await opts.onCommand(line).catch((err) => ({ output: `⚠ ${(err as Error).message}` }) as CommandResult);
          if ("interactive" in res) {
            // O comando precisa do terminal de verdade: suspende a TUI, roda, retoma.
            suspended = true;
            process.stdout.write("\x1b[?25h\x1b[?1049l");
            stdin.setRawMode?.(false);
            output = await res.run().catch((err) => `⚠ ${(err as Error).message}`);
            process.stdout.write("\x1b[?1049h\x1b[?25l");
            stdin.setRawMode?.(true);
            forceFull = true;
            suspended = false;
          } else {
            output = res.output;
          }
        }
        if (state.mode === "executing") {
          state = { ...state, mode: "nav", view: "console", output: { title: `> ${line}`, lines: output.split("\n") } };
        } else {
          // O usuário escapou durante a execução: nada de arrancar ele
          // pra cá — o resultado vive no board/runs; só um aviso no chat.
          state = { ...state, chat: [...state.chat, { role: "maestro", text: `⌘ ${line} concluiu em segundo plano — o resultado está no board.` }] };
        }
        await reload();
      } else if (result.cancel) {
        const message = opts?.onCancel
          ? await opts.onCancel(state.detailKey ?? "").catch((err) => `⚠ ${(err as Error).message}`)
          : "Cancelamento não está ligado neste contexto.";
        state = { ...state, view: "console", output: { title: "⛔ cancelar run", lines: message.split("\n") } };
        await reload();
      } else if (result.refresh) {
        await reload();
      }
      if (state.quit) resolve();
      else draw();
    });
    draw();
  });

  clearInterval(timer);
  offLive?.();
  stdin.pause();
  process.stdout.off("resize", onResize);
  stdin.setRawMode?.(false);
  process.stdout.write("\x1b[?25h\x1b[?1049l");
}
