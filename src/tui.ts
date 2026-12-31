import { emitKeypressEvents } from "node:readline";
import { boardRows, groupRunsByEpic, sortRows, SORT_KEYS, type BoardRow, type SortKey } from "./board.js";
import type { HarnessRun } from "./contract.js";
import { fmtDay, fmtDayFull, type EpicProgress } from "./epics.js";
import { machineLine, resourcesLabel } from "./sysinfo.js";
import { accent, bold, dim, fractionalBar, gradientText, muted, padEndVisible, progressBarColored, selected as selectedStyle, statusDot, truncateVisible, warn } from "./theme.js";
import { epicTree, lastMessage } from "./tree.js";
import { providerUsage, renderProviderUsage } from "./usage.js";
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
  budgets?: import("./usage.js").Budgets;
  detail?: { children: TrackerIssue[]; v2runs: HarnessRun[] };
}

export interface ChatEntry {
  role: "user" | "maestro";
  text: string;
}

export interface TuiState {
  selected: number;
  view: "board" | "detail" | "console" | "thinking";
  detailKey?: string;
  mode: "nav" | "input" | "thinking" | "command" | "executing";
  input: string;
  chat: ChatEntry[];
  output?: { title: string; lines: string[] };
  sortKey: SortKey;
  sortDir: 1 | -1;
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
  sortKey: "activity",
  sortDir: -1,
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
export function applyKey(state: TuiState, rawKey: string, epicKeys: string[]): { state: TuiState; refresh: boolean; submit?: string; command?: string; cancel?: boolean } {
  const key = SS3_TO_CSI[rawKey] ?? rawKey;
  const next: TuiState = { ...state, chat: [...state.chat] };
  let refresh = false;
  let cancel = false;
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
  if (next.mode === "thinking" || next.mode === "executing") {
    // Esc devolve a navegação: o trabalho continua em segundo plano e o
    // resultado cai no chat/board quando termina — a TUI nunca é refém
    // de um agente trabalhando.
    if (key === "\u001b") next.mode = "nav";
    return { state: next, refresh, submit, command };
  }

  if (next.view === "console") {
    if (key === "\u001b" || key === "\u001b[D" || key === "\r" || key === "q") {
      next.view = "board";
      next.output = undefined;
    }
    return { state: next, refresh, submit, command };
  }

  if (next.view === "thinking") {
    if (key === "\u001b" || key === "\u001b[D") {
      next.view = "detail";
      refresh = true;
    }
    return { state: next, refresh, submit, command };
  }

  if (next.view === "detail" && key === "t") {
    next.view = "thinking";
    refresh = true;
    return { state: next, refresh, submit, command };
  }

  if (next.view === "detail" && key === "x") {
    cancel = true;
    return { state: next, refresh, submit, command, cancel };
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
    case "s": {
      const i = SORT_KEYS.indexOf(next.sortKey);
      next.sortKey = SORT_KEYS[(i + 1) % SORT_KEYS.length];
      break;
    }
    case "S":
      next.sortDir = next.sortDir === 1 ? -1 : 1;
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

/** Barra de progresso suave (precisão de 1/8 de célula). */
export function progressBar(ok: number, total: number, width = 16): string {
  if (total === 0) return "░".repeat(width);
  return fractionalBar((ok / total) * width, width);
}

/** Os índices das linhas que mudaram entre dois frames — o redraw escreve só elas. */
export function diffLines(prev: string[], next: string[]): number[] {
  const changed: number[] = [];
  for (let i = 0; i < Math.max(prev.length, next.length); i++) {
    if (prev[i] !== next[i]) changed.push(i);
  }
  return changed;
}

const PULSE = ["◐", "◓", "◑", "◒"];

/** Atividade recente: hoje mostra a hora; antes, o dia/mês. */
export function fmtActivity(iso: string, now: number): string {
  const date = new Date(iso);
  const today = new Date(now);
  const sameDay = date.getDate() === today.getDate() && date.getMonth() === today.getMonth() && date.getFullYear() === today.getFullYear();
  return sameDay
    ? date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

function elapsed(r: RunRecord, now: number): string {
  return fmtDuration(r.status === "running" ? now - Date.parse(r.startedAt) : r.durationMs);
}

/** O sinal de vida do run: há quanto tempo o provider streamou algo. Silêncio longo em run rodando = suspeito de empacado. */
export function heartbeat(r: RunRecord, now: number): { ageMs: number; stale: boolean } {
  const last = Date.parse(r.updatedAt ?? r.startedAt);
  const ageMs = Math.max(0, now - last);
  return { ageMs, stale: r.status === "running" && ageMs > 120_000 };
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

/** A tela do thinking: o raciocínio do agente mais recente do épico, ao vivo. */
export function renderThinking(data: TuiData, state: TuiState, now: number): string {
  const key = state.detailKey ?? "";
  const runs = data.records.filter((r) => r.epic === key);
  const run = runs.find((r) => r.status === "running") ?? runs[runs.length - 1];
  const lines: string[] = [`${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("· THINKING")}`, machineLine(), ``];
  if (!run) {
    lines.push(muted(`nenhum run neste épico ainda — sem thinking pra mostrar`));
  } else {
    const status = run.status === "running" ? accent(`rodando há ${elapsed(run, now)}`) : run.exitCode === 0 ? "concluído" : `exit ${run.exitCode}`;
    lines.push(`${bold(run.agent)} ${muted(`via ${run.provider} · ${status}`)}`);
    if (run.status === "running") {
      const hb = heartbeat(run, now);
      lines.push(hb.stale ? warn(`⚠ sem sinal há ${fmtDuration(hb.ageMs)} — pode estar empacado (uma ferramenta longa também fica quieta; confira o processo)`) : muted(`último sinal há ${fmtDuration(hb.ageMs)}`));
    }
    lines.push(muted(run.task.slice(0, 100)), ``);
    if (run.activity) lines.push(`🔧 ${muted("agora:")} ${run.activity}`, ``);
    if (run.thinking) {
      const thinkingLines = run.thinking.split("\n");
      lines.push(...thinkingLines.slice(0, 34));
      if (thinkingLines.length > 34) lines.push(muted(`… +${thinkingLines.length - 34} linhas de thinking`));
      if (run.status === "running") lines.push(``, muted("thinking parcial — atualiza ao vivo conforme o provider streama"));
    } else if (run.activity) {
      lines.push(muted("o thinking chega quando o modelo raciocina em texto — por enquanto, a atividade dele é o sinal ao vivo"));
    } else if (run.output) {
      lines.push(muted("este provider não expôs thinking neste run — a última mensagem dele:"), ``, ...run.output.split("\n").slice(-12));
    } else {
      lines.push(muted("este provider não expôs thinking neste run"));
    }
  }
  lines.push(``, dim("←/Esc: voltar pro épico"));
  return lines.join("\n");
}

export function renderTui(data: TuiData, state: TuiState, now: number, width = 100): string {
  if (state.view === "console") return renderConsole(state);
  if (state.view === "thinking" && state.detailKey) return renderThinking(data, state, now);
  if (state.view === "detail" && state.detailKey) return renderEpicDetail(data, state, now);
  const { records, commits, epics } = data;
  const spin = SPINNER[state.frame % SPINNER.length];
  const pulse = PULSE[state.frame % PULSE.length];
  const lines: string[] = [
    `${gradientText("◆ GAQNO HARNESS")} ${muted("· ÉPICOS")}${state.paused ? ` ${muted("· ⏸ pausado (p retoma)")}` : ""}`,
    machineLine(),
    ``,
    ...chatLines(state, spin),
  ];
  const usage = providerUsage(records, now);
  const providerLines: string[] = usage.size ? [muted(`PROVIDERS · JANELA DE 5H`), renderProviderUsage(usage, data.budgets)] : [];
  const commitLines: string[] = commits.length ? [muted(`COMMITS RECENTES`), ...commits.slice(0, 5).map((c) => `  ${dim(c)}`)] : [];
  const sideLines: string[] = [...providerLines, ...(providerLines.length && commitLines.length ? [``] : []), ...commitLines];
  const rows = sortRows(boardRows(records, epics), state.sortKey, state.sortDir);
  const tableLines: string[] = [];
  if (!rows.length) {
    tableLines.push("Nenhum épico ou run ainda. Despache com --epic <KEY> ou fale com o Maestro (i).");
  } else {
    const marker = (k: SortKey, label: string) => (state.sortKey === k ? `${label}${state.sortDir === -1 ? "▼" : "▲"}` : label);
    const header =
      `  ${padEndVisible(muted("ÉPICO"), 13)}` +
      `${padEndVisible(muted(marker("name", "NOME")), 36)}` +
      `${padEndVisible(muted(marker("progress", "PROGRESSO")), 17)}` +
      `${padEndVisible(muted(marker("agents", "AGENTES")), 24)}` +
      `${padEndVisible(muted(marker("cost", "CUSTO")), 8)}` +
      `${muted(marker("activity", "ATIV"))}`;
    tableLines.push(header);
    rows.forEach((row, i) => {
      const isSelected = i === state.selected;
      const cursor = isSelected ? "❯" : " ";
      const agentsCell = [
        ...row.agentsRunning.map((a) => `${a} ${accent(pulse)}`),
        ...row.agentsUsed.filter((a) => !row.agentsRunning.includes(a)),
      ].join(", ");
      const activity = fmtActivity(row.lastActivity, now);
      const text =
        `${cursor} ${padEndVisible(bold(row.key), 13)}` +
        `${padEndVisible(truncateVisible(row.name, 35), 36)}` +
        `${padEndVisible(`${progressBarColored(row.done, row.total, 10)} ${row.done}/${row.total}`, 17)}` +
        `${padEndVisible(truncateVisible(agentsCell || muted("—"), 23), 24)}` +
        `${padEndVisible(row.costUsd > 0 ? `$${row.costUsd.toFixed(2)}` : muted("—"), 8)}` +
        `${muted(activity)}`;
      tableLines.push(isSelected ? selectedStyle(text) : text);
    });
  }
  if (width >= 120 && sideLines.length) {
    // Diagramação em duas colunas: tabela à esquerda, painéis à direita.
    const sideWidth = 38;
    const leftWidth = width - sideWidth - 2;
    const total = Math.max(tableLines.length, sideLines.length);
    for (let i = 0; i < total; i++) {
      const left = tableLines[i] ?? "";
      const side = sideLines[i] ?? "";
      lines.push(side ? `${padEndVisible(left, leftWidth)}  ${side}` : left);
    }
  } else {
    if (providerLines.length) lines.push(...providerLines, ``);
    lines.push(...tableLines);
    if (commitLines.length) lines.push(``, ...commitLines);
  }
  lines.push(
    ``,
    dim(
      state.help
        ? "↑/↓ ou j/k: navegar · Enter/→: abrir o épico (agentes ao vivo) · s: ordenar por outra coluna · S: inverter a ordem · i: falar com o Maestro · :: rodar um comando sem sair (roster, preset install, dispatch…) · r: atualizar · p: pausar · q: sair"
        : "Enter: abrir épico · s: ordenar · i: Maestro · :: comando · ?: ajuda · q: sair",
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
  const tree = epicTree(data.detail?.children ?? [], runs, data.detail?.v2runs ?? [], key);
  const runLine = (r: RunRecord): string[] => {
    const out: string[] = [];
    if (r.status === "running") {
      const hb = heartbeat(r, now);
      const beat = hb.stale ? warn(`⚠ sem sinal há ${fmtDuration(hb.ageMs)} — pode estar empacado`) : muted(`sinal há ${fmtDuration(hb.ageMs)}`);
      out.push(`${accent(spin)} ${bold(r.agent)} ${muted(`via ${r.provider}`)} · ${accent(`rodando há ${elapsed(r, now)}`)} ${muted("·")} ${beat} ${muted("·")} ${r.task.slice(0, 44)}`);
    } else {
      const mark = r.cancelled ? "⛔" : r.exitCode === 0 ? "✓" : "✗";
      const message = lastMessage(r.output);
      out.push(`${mark} ${bold(r.agent)} ${muted(`via ${r.provider}`)} · ${elapsed(r, now)}${message ? ` ${muted("·")} "${message}"` : ` ${muted("·")} ${r.task.slice(0, 56)}`}`);
    }
    if (r.thinking) out.push(`   💭 ${muted(lastMessage(r.thinking, 90))}`);
    if (r.activity && (r.status === "running" || !r.thinking)) out.push(`   🔧 ${muted(r.activity)}`);
    return out;
  };
  const v2Lines = (v2: HarnessRun, indent: string): string[] => {
    const stateMark = v2.state === "done" ? statusDot("ok") : v2.state === "failed" ? statusDot("fail") : `${accent(spin)} ${v2.state}`;
    const out = [`${indent}${stateMark} ${muted("·")} ${bold("pipeline v2")} ${muted(`· tentativa ${v2.attempt}/${v2.maxAttempts} · tokens ${v2.usedTokens} ·`)} ${v2.title.slice(0, 48)}`];
    for (const step of v2.steps.slice(0, 6)) {
      const mark = step.status === "ok" ? "✓" : step.status === "error" ? "✗" : "…";
      out.push(`${indent}  ${mark} ${step.id} ${muted(String((step.input as { title?: string })?.title ?? "").slice(0, 56))}`);
    }
    return out;
  };
  if (tree.children.length) {
    lines.push(bold("FILHAS"));
    for (const node of tree.children.slice(0, 8)) {
      const child = node.issue;
      const dot = child.category === "done" ? statusDot("ok") : child.category === "indeterminate" ? statusDot("running") : statusDot("fail");
      lines.push(`${dot} ${bold(child.key)} ${muted(`· ${child.status} ·`)} ${child.summary.slice(0, 64)}`);
      const ordered = [...node.runs.filter((r) => r.status === "running"), ...node.runs.filter((r) => r.status !== "running").reverse()];
      for (const r of ordered.slice(0, 3)) {
        const [first, ...rest] = runLine(r);
        lines.push(`  └─ ${first}`, ...rest.map((l) => `     ${l}`));
      }
      if (ordered.length > 3) lines.push(`  └─ ${muted(`… +${ordered.length - 3} runs`)}`);
      for (const v2 of node.v2runs.slice(0, 2)) lines.push(...v2Lines(v2, "  └─ "));
      if (!node.runs.length && !node.v2runs.length) lines.push(`  └─ ${muted("sem agentes ainda")}`);
    }
    lines.push(``);
  }
  lines.push(bold("AGENTES NO ÉPICO"));
  const unRunning = tree.unassigned.filter((r) => r.status === "running");
  const unFinished = tree.unassigned.filter((r) => r.status !== "running").slice(-4).reverse();
  if (!unRunning.length && !unFinished.length && !tree.unassignedV2.length) {
    lines.push(muted("  ninguém solto no épico agora — o trabalho aparece embaixo de cada filha"));
  }
  for (const r of [...unRunning, ...unFinished]) {
    const [first, ...rest] = runLine(r);
    lines.push(`  ${first}`, ...rest.map((l) => `  ${l}`));
  }
  for (const v2 of tree.unassignedV2.slice(0, 3)) lines.push(...v2Lines(v2, "  "));
  lines.push(``, dim("←/Esc: voltar · t: thinking do agente · x: cancelar o run · i: falar com o Maestro · :: comando · q: sair"));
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
    onCancel?: (epicKey: string) => Promise<string>;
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

  let lastFrame: string[] | null = null;
  let forceFull = true;
  let lastViewKey = "";
  const draw = () => {
    state = { ...state, frame: state.frame + 1 };
    const cols = process.stdout.columns || 120; // 0 (PTY sem tamanho) também cai no padrão — senão toda linha trunca pra ""
    const content = frameLines(renderTui(data, state, Date.now(), cols), cols);
    const lines = content.split("\n");
    const viewKey = `${state.view}:${state.detailKey ?? ""}`;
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

  await new Promise<void>((resolve) => {
    stdin.on("keypress", async (_str, key: { sequence?: string; name?: string; ctrl?: boolean }) => {
      const seq = normalizeKey(key.sequence ?? "", key);
      const sortedKeys = sortRows(boardRows(data.records, data.epics), state.sortKey, state.sortDir).map((r) => r.key);
      const result = applyKey(state, seq, sortedKeys);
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
            forceFull = true;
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
  process.stdout.off("resize", onResize);
  stdin.setRawMode?.(false);
  process.stdout.write("\x1b[?25h\x1b[?1049l");
}
