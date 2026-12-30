import { emitKeypressEvents } from "node:readline";
import { groupRunsByEpic } from "./board.js";
import { machineLine, resourcesLabel } from "./sysinfo.js";
import { accent, bold, dim, muted, progressBarColored, selected as selectedStyle, statusDot, truncateVisible } from "./theme.js";
import type { RunRecord } from "./types.js";

/**
 * A visão de épicos interativa: terminal em modo raw, sem dependência.
 * Atalhos: ↑/↓ ou j/k navegam · Enter expande/recolhe o épico · r atualiza
 * na hora · p pausa a atualização · ? ajuda · q sai.
 * Progresso é projeção dos run records: run nasce "running" (spinner +
 * tempo decorrido) e vira "done" quando o provedor volta.
 */
export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface TuiState {
  selected: number;
  expanded: Set<string>;
  paused: boolean;
  help: boolean;
  quit: boolean;
  frame: number;
}

export const initialTuiState = (): TuiState => ({
  selected: 0,
  expanded: new Set<string>(),
  paused: false,
  help: false,
  quit: false,
  frame: 0,
});

/** Redutor puro de teclas: testável sem TTY. `refresh` é efeito colateral sinalizado pro loop. */
export function applyKey(state: TuiState, key: string, epicKeys: string[]): { state: TuiState; refresh: boolean } {
  const next: TuiState = { ...state, expanded: new Set(state.expanded) };
  let refresh = false;
  switch (key) {
    case "q":
    case "\u0003": // Ctrl+C
      next.quit = true;
      break;
    case "j":
    case "\u001b[B": // seta pra baixo
      next.selected = Math.min(next.selected + 1, Math.max(0, epicKeys.length - 1));
      break;
    case "k":
    case "\u001b[A": // seta pra cima
      next.selected = Math.max(next.selected - 1, 0);
      break;
    case "\r":
    case " ": {
      const epic = epicKeys[next.selected];
      if (epic) (next.expanded.has(epic) ? next.expanded.delete(epic) : next.expanded.add(epic));
      break;
    }
    case "r":
      refresh = true;
      break;
    case "p":
      next.paused = !next.paused;
      break;
    case "?":
      next.help = !next.help;
      break;
  }
  return { state: next, refresh };
}

/** Barra de progresso em blocos: fração de runs ok do épico. */
export function progressBar(ok: number, total: number, width = 16): string {
  if (total === 0) return "░".repeat(width);
  const filled = Math.round((ok / total) * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function elapsed(r: RunRecord, now: number): string {
  const ms = r.status === "running" ? now - Date.parse(r.startedAt) : r.durationMs;
  return `${(ms / 1000).toFixed(0)}s`;
}

export function renderTui(records: RunRecord[], commits: string[], state: TuiState, now: number, epics?: import("./epics.js").EpicProgress[]): string {
  const groups = groupRunsByEpic(records);
  const keys = [...groups.keys()];
  const spin = SPINNER[state.frame % SPINNER.length];
  const lines: string[] = [
    `${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("· ÉPICOS")}${state.paused ? ` ${muted("· ⏸ pausado (p retoma)")}` : ""}`,
    machineLine(),
    ``,
  ];
  if (epics) {
    for (const { epic, childrenTotal, childrenDone } of epics) {
      const progress = childrenTotal ? `${progressBarColored(childrenDone, childrenTotal)} ${childrenDone}/${childrenTotal}` : muted("sem filhas");
      lines.push(`${accent("◆")} ${bold(epic.key)} ${muted(`· ${epic.status} ·`)} ${progress} ${muted(`· ${epic.summary.slice(0, 60)}`)}`);
    }
    lines.push(``);
  }
  if (!keys.length) lines.push("Nenhum run registrado ainda. Despache com --epic <KEY>.");
  keys.forEach((epic, i) => {
    const runs = groups.get(epic)!;
    const ok = runs.filter((r) => r.exitCode === 0 && r.status !== "running").length;
    const running = runs.filter((r) => r.status === "running");
    const isSelected = i === state.selected;
    const cursor = isSelected ? "❯" : " ";
    const runMark = running.length ? ` ${accent(spin)} ${running.length} rodando` : "";
    const row = `${cursor} ${bold(epic)}  ${progressBarColored(ok, runs.length)} ${ok}/${runs.length} ok · ${resourcesLabel(runs)}${runMark}`;
    lines.push(isSelected ? selectedStyle(row) : row);
    if (state.expanded.has(epic)) {
      for (const r of [...runs].reverse().slice(0, 6)) {
        const mark = r.status === "running" ? `${accent(spin)} ${muted("rodando")}` : r.exitCode === 0 ? `${statusDot("ok")} ok` : `${statusDot("fail")} exit ${r.exitCode}`;
        const res = r.status === "done" && (r.cpuMs !== undefined || r.peakMemMb !== undefined)
          ? muted(` · CPU ${((r.cpuMs ?? 0) / 1000).toFixed(1)}s · RAM pico ${(r.peakMemMb ?? 0).toFixed(0)} MB`)
          : "";
        lines.push(`    ${mark} ${muted("·")} ${r.agent} ${muted(`via ${r.provider}`)} · ${elapsed(r, now)}${res} ${muted("·")} ${r.task.slice(0, 64)}`);
      }
    }
  });
  if (commits.length) {
    lines.push(``, muted(`COMMITS RECENTES`));
    for (const c of commits.slice(0, 5)) lines.push(`  ${dim(c)}`);
  }
  lines.push(``, dim(state.help ? "↑/↓ ou j/k: navegar · Enter: expandir · r: atualizar · p: pausar · ?: ajuda · q: sair" : "?: ajuda · q: sair"));
  return lines.join("\n");
}

/** Loop da TUI: só roda com TTY de verdade; quem chama decide o fallback. */
export async function runTui(
  load: () => Promise<{ records: RunRecord[]; commits: string[]; epics?: import("./epics.js").EpicProgress[] }>,
): Promise<void> {
  let state = initialTuiState();
  const stdin = process.stdin;
  // Tela alternativa (1049): a TUI vive numa tela própria, redesenha NO
  // LUGAR (cursor-home + apaga-abaixo) e ao sair o terminal volta ao que
  // estava — sem empilhar quadros no scrollback.
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  const { splashFrames } = await import("./ascii.js");
  let data = await splashFrames("carregando épicos, agentes e tracker…", load);
  stdin.setRawMode?.(true);
  stdin.resume();
  emitKeypressEvents(stdin);

  let firstDraw = true;
  const draw = () => {
    state = { ...state, frame: state.frame + 1 };
    const cols = process.stdout.columns ?? 120;
    // Trunca cada linha na largura do terminal: linha que quebra vira
    // duas, desalinha o quadro e deixa resíduo da tela anterior.
    const content = renderTui(data.records, data.commits, state, Date.now(), data.epics)
      .split("\n")
      .map((line) => truncateVisible(line, cols))
      .join("\n");
    // Primeiro quadro depois do loading: clear total uma vez; depois,
    // redesenho no lugar (home + apaga-abaixo).
    process.stdout.write((firstDraw ? "\x1b[2J" : "") + "\x1b[H" + content + "\x1b[J");
    firstDraw = false;
  };
  const onResize = () => draw();
  process.stdout.on("resize", onResize);
  const timer = setInterval(async () => {
    if (!state.paused) data = await load();
    draw();
  }, 1_000);

  await new Promise<void>((resolve) => {
    stdin.on("keypress", async (_str, key: { sequence?: string; name?: string; ctrl?: boolean }) => {
      const seq = key.ctrl && key.name === "c" ? "\u0003" : (key.sequence ?? "");
      const result = applyKey(state, seq, [...groupRunsByEpic(data.records).keys()]);
      state = result.state;
      if (result.refresh) data = await load();
      if (state.quit) resolve();
      else draw();
    });
    draw();
  });

  clearInterval(timer);
  process.stdout.off("resize", onResize);
  stdin.setRawMode?.(false);
  process.stdout.write("\x1b[?25h\x1b[?1049l"); // devolve cursor e a tela original
}
