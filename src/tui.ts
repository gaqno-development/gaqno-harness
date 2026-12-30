import { emitKeypressEvents } from "node:readline";
import { groupRunsByEpic } from "./board.js";
import type { HarnessRun } from "./contract.js";
import { fmtDay, fmtDayFull, type EpicProgress } from "./epics.js";
import { machineLine, resourcesLabel } from "./sysinfo.js";
import { accent, bold, dim, muted, progressBarColored, selected as selectedStyle, statusDot, truncateVisible } from "./theme.js";
import type { TrackerIssue } from "./tracker.js";
import type { RunRecord } from "./types.js";

/**
 * O dashboard interativo: board de épicos (do tracker + runs locais),
 * detalhe do épico com os agentes trabalhando em tempo real, e a
 * camada de conversa com o Maestro por cima de tudo (tecla i).
 * Atalhos: ↑/↓ ou j/k navegam · Enter/→ abre o épico · ←/Esc volta ·
 * i fala com o Maestro · r atualiza · p pausa · ? ajuda · q sai.
 * O loop redesenha a cada 1s a partir dos records em disco e do
 * tracker: run que nasce "running" aparece com spinner e relógio.
 */
export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface TuiData {
  records: RunRecord[];
  commits: string[];
  epics?: EpicProgress[];
  v2runs?: HarnessRun[];
  detail?: { children: TrackerIssue[]; v2runs: HarnessRun[] };
}

export interface ChatEntry {
  role: "user" | "maestro";
  text: string;
}

export interface TuiState {
  selected: number;
  view: "board" | "detail" | "console";
  detailKey?: string;
  mode: "nav" | "input" | "thinking" | "command" | "executing";
  input: string;
  chat: ChatEntry[];
  output?: { title: string; lines: string[] };
  paused: boolean;
  help: boolean;
  quit: boolean;
  frame: number;
}

export const initialTuiState = (): TuiState => ({
  selected: 0,
  view: "board",
  mode: "nav",
  input: "",
  chat: [],
  paused: false,
  help: false,
  quit: false,
  frame: 0,
});

/** A lista navegável: épicos do tracker primeiro, depois os grupos locais que o tracker não tem. */
export function allEpicKeys(records: RunRecord[], epics?: EpicProgress[]): string[] {
  const fromTracker = (epics ?? []).map((e) => e.epic.key);
  const local = [...groupRunsByEpic(records).keys()].filter((k) => !fromTracker.includes(k));
  return [...fromTracker, ...local];
}

const SS3_TO_CSI: Record<string, string> = {
  "\u001bOA": "\u001b[A",
  "\u001bOB": "\u001b[B",
  "\u001bOC": "\u001b[C",
  "\u001bOD": "\u001b[D",
};
const NAME_TO_SEQ: Record<string, string> = {
  up: "\u001b[A",
  down: "\u001b[B",
  right: "\u001b[C",
  left: "\u001b[D",
  return: "\r",
  enter: "\r",
  escape: "\u001b",
  backspace: "\u007f",
  space: " ",
};

/**
 * Normaliza a tecla pras sequências canônicas que o applyKey entende.
 * Terminais mandam as setas de três jeitos: CSI (ESC[A), SS3 (ESC OA —
 * modo aplicação, comum no Windows Terminal) ou só o `name` do evento
 * keypress do Node. Sem isso, direcional "não funciona" em metade dos
 * terminais.
 */
export function normalizeKey(sequence: string, key?: { name?: string; ctrl?: boolean }): string {
  if (key?.ctrl && key.name === "c") return "\u0003";
  if (sequence && SS3_TO_CSI[sequence]) return SS3_TO_CSI[sequence];
  if (sequence && sequence.length > 0 && !sequence.startsWith("\u001b")) return sequence;
  if (key?.name && NAME_TO_SEQ[key.name]) return NAME_TO_SEQ[key.name];
  return sequence;
}

/** Redutor puro de teclas: testável sem TTY. `submit` = mensagem pro Maestro; `command` = comando pra executar sem sair da TUI. */
export function applyKey(state: TuiState, rawKey: string, epicKeys: string[]): { state: TuiState; refresh: boolean; submit?: string; command?: string } {
  const key = SS3_TO_CSI[rawKey] ?? rawKey;
  const next: TuiState = { ...state, chat: [...state.chat] };
  let refresh = false;
  let submit: string | undefined;
  let command: string | undefined;

  if (key === "\u0003") {
    next.quit = true;
    return { state: next, refresh, submit, command };
  }

  if (next.mode === "input" || next.mode === "command") {
    if (key === "\r") {
      const text = next.input.trim();
      if (next.mode === "input") {
        submit = text || undefined;
        if (submit) {
          next.chat.push({ role: "user", text: submit });
          next.mode = "thinking";
        } else next.mode = "nav";
      } else {
        command = text || undefined;
        next.mode = command ? "executing" : "nav";
      }
      next.input = "";
    } else if (key === "\u001b") {
      next.mode = "nav";
      next.input = "";
    } else if (key === "\u007f") {
      next.input = next.input.slice(0, -1);
    } else if (key.length === 1 && key >= " ") {
      next.input += key;
    }
    return { state: next, refresh, submit, command };
  }
  if (next.mode === "thinking" || next.mode === "executing") return { state: next, refresh, submit, command };

  if (next.view === "console") {
    if (key === "\u001b" || key === "\u001b[D" || key === "\r" || key === "q") {
      next.view = "board";
      next.output = undefined;
    }
    return { state: next, refresh, submit, command };
  }

  switch (key) {
    case "q":
      next.quit = true;
      break;
    case "i":
      next.mode = "input";
      break;
    case ":":
      next.mode = "command";
      break;
    case "j":
    case "\u001b[B":
      if (next.view === "board") next.selected = Math.min(next.selected + 1, Math.max(0, epicKeys.length - 1));
      break;
    case "k":
    case "\u001b[A":
      if (next.view === "board") next.selected = Math.max(next.selected - 1, 0);
      break;
    case "\r":
    case "\u001b[C": {
      const epic = epicKeys[next.selected];
      if (epic && next.view === "board") {
        next.view = "detail";
        next.detailKey = epic;
        refresh = true;
      }
      break;
    }
    case "\u001b":
    case "\u001b[D":
      if (next.view === "detail") {
        next.view = "board";
        next.detailKey = undefined;
        refresh = true;
      }
      break;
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
  return { state: next, refresh, submit, command };
}

/** Barra de progresso em blocos (runs ok do épico). */
export function progressBar(ok: number, total: number, width = 16): string {
  if (total === 0) return "░".repeat(width);
  const filled = Math.round((ok / total) * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function elapsed(r: RunRecord, now: number): string {
  const ms = r.status === "running" ? now - Date.parse(r.startedAt) : r.durationMs;
  const s = Math.max(0, Math.floor(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

function chatLines(state: TuiState, spin: string): string[] {
  const lines: string[] = [];
  for (const entry of state.chat.slice(-4)) {
    const who = entry.role === "user" ? bold("Você") : `${accent("🎼")} ${bold("Maestro")}`;
    const text = entry.text.length > 300 ? `${entry.text.slice(0, 300)}…` : entry.text;
    lines.push(`${who} ${muted("·")} ${text.split("\n").join(" ")}`);
  }
  if (state.mode === "input") lines.push(`${accent("🎼")} ${bold("Maestro")} ${muted(">")} ${state.input}▌`);
  else if (state.mode === "thinking") lines.push(`${accent(spin)} ${muted("Maestro pensando…")}`);
  else if (state.mode === "command") lines.push(`${accent(">")} ${state.input}▌`);
  else if (state.mode === "executing") lines.push(`${accent(spin)} ${muted("executando comando…")}`);
  else if (!state.chat.length) lines.push(dim("🎼 Maestro · aperte i e converse: ele gere e acompanha todos os épicos"));
  if (lines.length) lines.push(``);
  return lines;
}

/** O painel console: a saída do comando que rodou sem sair da TUI. */
export function renderConsole(state: TuiState): string {
  const output = state.output ?? { title: "", lines: [] };
  const lines = [
    `${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("· CONSOLE")}`,
    ``,
    bold(output.title),
    ``,
    ...output.lines.slice(0, 30),
    ...(output.lines.length > 30 ? [muted(`… +${output.lines.length - 30} linhas`)] : []),
    ``,
    dim("Esc: voltar pro board"),
  ];
  return lines.join("\n");
}

export function renderTui(data: TuiData, state: TuiState, now: number): string {
  if (state.view === "console") return renderConsole(state);
  if (state.view === "detail" && state.detailKey) return renderEpicDetail(data, state, now);
  const { records, commits, epics } = data;
  const groups = groupRunsByEpic(records);
  const keys = allEpicKeys(records, epics);
  const spin = SPINNER[state.frame % SPINNER.length];
  const lines: string[] = [
    `${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("· ÉPICOS")}${state.paused ? ` ${muted("· ⏸ pausado (p retoma)")}` : ""}`,
    machineLine(),
    ``,
    ...chatLines(state, spin),
  ];
  if (epics) {
    epics.forEach(({ epic, childrenTotal, childrenDone, eta }, i) => {
      const isSelected = state.selected === i;
      const cursor = isSelected ? "❯" : " ";
      const progress = childrenTotal ? `${progressBarColored(childrenDone, childrenTotal)} ${childrenDone}/${childrenTotal}` : muted("sem filhas");
      const dates = epic.created ? muted(` · início ${fmtDay(epic.created)}${eta ? ` · ETA ${fmtDay(eta)}` : ""}`) : "";
      const row = `${cursor} ${accent("◆")} ${bold(epic.key)} ${muted(`· ${epic.status} ·`)} ${progress}${dates} ${muted(`· ${epic.summary.slice(0, 52)}`)}`;
      lines.push(isSelected ? selectedStyle(row) : row);
    });
    if (epics.length) lines.push(``);
  }
  const trackerKeys = new Set((epics ?? []).map((e) => e.epic.key));
  const localKeys = keys.filter((k) => !trackerKeys.has(k));
  if (!keys.length) lines.push("Nenhum épico ou run ainda. Despache com --epic <KEY> ou fale com o Maestro (i).");
  localKeys.forEach((epic) => {
    const i = keys.indexOf(epic);
    const runs = groups.get(epic)!;
    const ok = runs.filter((r) => r.exitCode === 0 && r.status !== "running").length;
    const running = runs.filter((r) => r.status === "running");
    const isSelected = i === state.selected;
    const cursor = isSelected ? "❯" : " ";
    const runMark = running.length ? ` ${accent(spin)} ${running.length} rodando` : "";
    const row = `${cursor} ${bold(epic)}  ${progressBarColored(ok, runs.length)} ${ok}/${runs.length} ok · ${resourcesLabel(runs)}${runMark} ${muted("(só local)")}`;
    lines.push(isSelected ? selectedStyle(row) : row);
  });
  if (commits.length) {
    lines.push(``, muted(`COMMITS RECENTES`));
    for (const c of commits.slice(0, 5)) lines.push(`  ${dim(c)}`);
  }
  lines.push(
    ``,
    dim(
      state.help
        ? "↑/↓ ou j/k: navegar · Enter/→: abrir o épico (agentes ao vivo) · i: falar com o Maestro · :: rodar um comando sem sair (roster, preset install, dispatch…) · r: atualizar · p: pausar · q: sair"
        : "Enter: abrir épico · i: Maestro · :: comando · ?: ajuda · q: sair",
    ),
  );
  return lines.join("\n");
}

/** A tela do épico: metadados, filhas e os agentes trabalhando AO VIVO (runs v1 + passos dos runs v2). */
export function renderEpicDetail(data: TuiData, state: TuiState, now: number): string {
  const key = state.detailKey!;
  const spin = SPINNER[state.frame % SPINNER.length];
  const epicProgress = data.epics?.find((e) => e.epic.key === key);
  const runs = data.records.filter((r) => r.epic === key);
  const lines: string[] = [
    `${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("· ÉPICO")}`,
    machineLine(),
    ``,
    ...chatLines(state, spin),
  ];
  if (epicProgress) {
    const { epic, childrenTotal, childrenDone, eta } = epicProgress;
    lines.push(`${accent("◆")} ${bold(epic.key)} ${muted(`· ${epic.status}`)}`);
    lines.push(epic.summary);
    lines.push(
      muted(
        `início ${fmtDayFull(epic.created)} · atualizado ${fmtDayFull(epic.updated)}${eta ? ` · ETA ${fmtDayFull(eta)} (pelo ritmo das filhas)` : ""}${epic.duedate ? ` · prazo ${fmtDayFull(epic.duedate)}` : ""}`,
      ),
    );
    lines.push(
      childrenTotal ? `${progressBarColored(childrenDone, childrenTotal)} ${childrenDone}/${childrenTotal} filhas concluídas` : muted("sem filhas"),
      ``,
    );
  } else {
    lines.push(`${accent("◆")} ${bold(key)} ${muted("· épico só local (sem dados do tracker)")}`, ``);
  }
  const children = data.detail?.children ?? [];
  if (children.length) {
    lines.push(bold("FILHAS"));
    for (const child of children.slice(0, 10)) {
      const dot = child.category === "done" ? statusDot("ok") : child.category === "indeterminate" ? statusDot("running") : statusDot("fail");
      lines.push(`  ${dot} ${bold(child.key)} ${muted(`· ${child.status} ·`)} ${child.summary.slice(0, 64)}`);
    }
    lines.push(``);
  }
  lines.push(bold("AGENTES TRABALHANDO"));
  const running = runs.filter((r) => r.status === "running");
  const finished = runs.filter((r) => r.status !== "running").slice(-4).reverse();
  if (!running.length && !finished.length && !(data.detail?.v2runs.length ?? 0)) {
    lines.push(muted("  ninguém neste épico agora — despache com --epic ou peça ao Maestro (i)"));
  }
  for (const r of running) {
    lines.push(`  ${accent(spin)} ${bold(r.agent)} ${muted(`via ${r.provider}`)} · ${accent(`rodando há ${elapsed(r, now)}`)} ${muted("·")} ${r.task.slice(0, 64)}`);
  }
  for (const r of finished) {
    const mark = r.exitCode === 0 ? `${statusDot("ok")} ok` : `${statusDot("fail")} exit ${r.exitCode}`;
    lines.push(`  ${mark} ${muted("·")} ${r.agent} ${muted(`via ${r.provider}`)} · ${elapsed(r, now)} ${muted("·")} ${r.task.slice(0, 64)}`);
  }
  for (const v2 of (data.detail?.v2runs ?? []).slice(0, 3)) {
    const stateMark = v2.state === "done" ? statusDot("ok") : v2.state === "failed" ? statusDot("fail") : `${accent(spin)} ${v2.state}`;
    lines.push(`  ${stateMark} ${muted("·")} ${bold("pipeline v2")} ${muted(`· tentativa ${v2.attempt}/${v2.maxAttempts} · tokens ${v2.usedTokens} ·`)} ${v2.title.slice(0, 48)}`);
    for (const step of v2.steps.slice(0, 6)) {
      const mark = step.status === "ok" ? "✓" : step.status === "error" ? "✗" : "…";
      lines.push(`      ${mark} ${step.id} ${muted(String((step.input as { title?: string })?.title ?? "").slice(0, 56))}`);
    }
  }
  lines.push(``, dim("←/Esc: voltar · i: falar com o Maestro · q: sair"));
  return lines.join("\n");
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
  },
): Promise<void> {
  let state = initialTuiState();
  const stdin = process.stdin;
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  const { splashFrames } = await import("./ascii.js");
  let data = await splashFrames("carregando épicos, agentes e tracker…", () => load({}));
  stdin.setRawMode?.(true);
  stdin.resume();
  emitKeypressEvents(stdin);

  let firstDraw = true;
  const draw = () => {
    state = { ...state, frame: state.frame + 1 };
    const cols = process.stdout.columns || 120; // 0 (PTY sem tamanho) também cai no padrão — senão toda linha trunca pra ""
    const content = frameLines(renderTui(data, state, Date.now()), cols);
    process.stdout.write((firstDraw ? "\x1b[2J" : "") + "\x1b[H" + content + "\x1b[J");
    firstDraw = false;
  };
  const reload = async () => {
    data = await load({ detailKey: state.view === "detail" ? state.detailKey : undefined });
  };
  const onResize = () => draw();
  process.stdout.on("resize", onResize);
  const timer = setInterval(async () => {
    if (!state.paused && state.mode !== "input" && state.mode !== "command") await reload();
    draw();
  }, 1_000);

  await new Promise<void>((resolve) => {
    stdin.on("keypress", async (_str, key: { sequence?: string; name?: string; ctrl?: boolean }) => {
      const seq = normalizeKey(key.sequence ?? "", key);
      const result = applyKey(state, seq, allEpicKeys(data.records, data.epics));
      state = result.state;
      if (result.submit) {
        const message = result.submit;
        draw();
        const reply = opts?.onMaestro
          ? await opts.onMaestro(message, state.chat).catch((err) => `⚠ ${(err as Error).message}`)
          : "O Maestro não está ligado neste contexto.";
        state = { ...state, mode: "nav", chat: [...state.chat, { role: "maestro", text: reply }] };
        await reload();
      } else if (result.command) {
        const line = result.command;
        draw();
        let output = "Comandos não estão ligados neste contexto.";
        if (opts?.onCommand) {
          const res = await opts.onCommand(line).catch((err) => ({ output: `⚠ ${(err as Error).message}` }) as CommandResult);
          if ("interactive" in res) {
            // O comando precisa do terminal de verdade: suspende a TUI, roda, retoma.
            process.stdout.write("\x1b[?25h\x1b[?1049l");
            stdin.setRawMode?.(false);
            output = await res.run().catch((err) => `⚠ ${(err as Error).message}`);
            process.stdout.write("\x1b[?1049h\x1b[?25l");
            stdin.setRawMode?.(true);
            firstDraw = true;
          } else {
            output = res.output;
          }
        }
        state = { ...state, mode: "nav", view: "console", output: { title: `> ${line}`, lines: output.split("\n") } };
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
  process.stdout.off("resize", onResize);
  stdin.setRawMode?.(false);
  process.stdout.write("\x1b[?25h\x1b[?1049l");
}
