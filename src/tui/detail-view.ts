import type { HarnessRun } from "../contract.js";
import { COORDINATOR } from "../coordinator.js";
import { fmtDayFull } from "../epics.js";
import { machineText } from "../sysinfo.js";
import { accent, accentSoft, bold, danger, faint, muted, ok, padEndVisible, progressBarColored, warn } from "../theme.js";
import type { TrackerIssue } from "../tracker.js";
import { epicTree, lastMessage, type ChildNode } from "../tree.js";
import { runOutcome, TIMED_OUT_EXIT, type RunRecord } from "../types.js";
import { detailUi, waitingRuns, type DetailScroll } from "./detail-state.js";
import { fileTreeLines } from "./files-view.js";
import { flowLines } from "./flow-view.js";
import { approvalBody, detailFooter, logBody, tabsLine } from "./detail-tabs.js";
import { dockLines, workingLine } from "./dock.js";
import { elapsed, fmtDuration, heartbeatLabel, PULSE, retryLabel, SPINNER } from "./format.js";
import type { TuiData, TuiState } from "./state.js";
import { clip, fit, oneLine, spread } from "./text.js";

/** Largura de leitura: em tela larga, título e status não ficam em pontas opostas. */
const MAX_CONTENT = 120;

/** A tela do épico em três faixas: cabeçalho e pé fixos, corpo da aba rolável na altura que sobra. */
function detailLayout(data: TuiData, state: TuiState, now: number, fullWidth: number, height: number) {
  const ui = detailUi(state);
  const width = Math.max(20, fullWidth - 1); // a última coluna fica livre para o ESC[K do redraw
  const header = [...detailHeader(data, state, ui.tab === 1, width), tabsLine(ui, waitingRuns(data).length), ``];
  const tree = ui.tab === 1 ? treeBody(data, state, now, width, height) : undefined;
  const content =
    ui.tab === 2 ? approvalBody(data, ui) : ui.tab === 3 ? logBody(data.detail?.events, data.detail?.v2runs ?? []) : [...tree!.lines];
  const body = content.join("\n").split("\n");
  const hints = detailFooter(data, ui, width);
  const spin = SPINNER[state.frame % SPINNER.length];
  const footer = ui.prompt
    ? [faint("─".repeat(width)), ...hints]
    : dockLines(state, spin, width, hints, Math.max(hints.length, height - header.length - 3), ui.tab === 1 ? Math.max(3, Math.min(10, Math.floor(height / 4))) : 3, workingLine(data, now));
  const page = Math.max(3, height - header.length - footer.length);
  const max = Math.max(0, body.length - page);
  const scroll = Math.min(ui.scroll, max);
  if (Number.isFinite(page)) while (body.length < page) body.push(``);
  return { header, body, footer, page, max, start: ui.tab === 3 ? max - scroll : scroll, tree };
}

/** O quanto a aba aberta rola: o applyDetailKey usa pra não passar das pontas. */
export function detailScroll(data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): DetailScroll {
  const { max, page, tree } = detailLayout(data, state, now, width, height);
  return { max, page, agents: tree?.agents };
}

export function renderEpicDetail(data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): string {
  const { header, body, footer, page, max, start, tree } = detailLayout(data, state, now, width, height);
  if (max > 0) header[header.length - 2] += muted(`  linhas ${start + 1} a ${start + page} de ${body.length}`);
  const shown = body.slice(start, start + page);
  if (tree?.side) {
    // A árvore de arquivos fica parada ao lado enquanto o épico rola.
    const { width: left, lines } = tree.side(shown.length);
    lines.forEach((line, i) => (shown[i] = `${padEndVisible(shown[i], left)} ${faint("│")} ${line}`));
  }
  return [...header, ...shown, ...footer].join("\n");
}

/** Identidade do épico; `full` traz datas e progresso, que nas abas [2] e [3] dariam lugar ao conteúdo. */
function detailHeader(data: TuiData, state: TuiState, full: boolean, width: number): string[] {
  const key = state.detailKey!;
  const progress = data.epics?.find((e) => e.epic.key === key);
  const about = !progress ? "épico só local (sem dados do tracker)" : full ? progress.epic.status : oneLine(progress.epic.summary);
  const title = spread(`${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("·")} ${bold(key)} ${muted(`· ${about}`)}`, machineText(), width);
  if (!progress || !full) return [title, ``];
  const { epic, childrenTotal, childrenDone, eta } = progress;
  const dates = [
    eta ? `ETA ${fmtDayFull(eta)} (pelo ritmo das filhas)` : "",
    epic.duedate ? `prazo ${fmtDayFull(epic.duedate)}` : "",
    `início ${fmtDayFull(epic.created)}`,
    `atualizado ${fmtDayFull(epic.updated)}`,
  ].filter(Boolean);
  const done = childrenTotal ? `${progressBarColored(childrenDone, childrenTotal)} ${childrenDone}/${childrenTotal} filhas` : muted("sem filhas");
  return [title, ``, bold(fit(oneLine(epic.summary), width)), clip(`${done} ${muted(`· ${dates.join(" · ")}`)}`, width), ``];
}

/** As filhas pela ordem em que interessam: o que anda, o que espera, o que acabou. */
const GROUPS: { category: TrackerIssue["category"]; title: string; mark: string }[] = [
  { category: "indeterminate", title: "EM ANDAMENTO", mark: accentSoft("◐") },
  { category: "new", title: "A FAZER", mark: muted("○") },
  { category: "done", title: "CONCLUÍDAS", mark: ok("✓") },
];

const SIDE_MIN = 44;
/** Abaixo disso a árvore de arquivos entra embaixo do agente, em vez de ao lado. */
const SPLIT_WIDTH = 130;

const treeOf = (data: TuiData, key: string) => epicTree(data.detail?.children ?? [], data.records.filter((r) => r.epic === key), data.detail?.v2runs ?? [], key);
const running = (r: RunRecord) => r.status === "running";
/** Os agentes que cada filha mostra: quem trabalha primeiro, depois os mais recentes. */
const shownRuns = (runs: RunRecord[]) => [...runs.filter(running), ...runs.filter((r) => !running(r)).reverse()];

/** Os runs do épico sem card: o coordenador (só a rodada mais nova, as outras são a mesma conversa) e os demais. */
function epicRuns(unassigned: RunRecord[]): { lead: RunRecord[]; direct: RunRecord[] } {
  const others = unassigned.filter((r) => r.agent !== COORDINATOR);
  return { lead: unassigned.filter((r) => r.agent === COORDINATOR).slice(-1), direct: [...others.filter(running), ...others.filter((r) => !running(r)).slice(-4).reverse()] };
}

/** O agente sob o cursor na aba [1]; sem escolha, o primeiro que está trabalhando, ou o primeiro da lista. */
export function selectedAgent(data: TuiData, state: TuiState): RunRecord | undefined {
  const ui = detailUi(state);
  if (!state.detailKey || ui.tab !== 1) return undefined;
  const tree = treeOf(data, state.detailKey);
  const { lead, direct } = epicRuns(tree.unassigned);
  const runs = [
    ...lead,
    ...GROUPS.flatMap(({ category }) => tree.children.filter((n) => n.issue.category === category)).flatMap((n) => shownRuns(n.runs).slice(0, 3)),
    ...direct,
  ];
  return runs.find((r) => r.id === ui.agentId) ?? runs.find(running) ?? runs[0];
}

interface TreeBody {
  lines: string[];
  agents: { id: string; line: number }[];
  /** A coluna da direita, para a altura que sobrar. */
  side?: (height: number) => { width: number; lines: string[] };
}

/** Aba [1]: o fluxo, as filhas e os agentes trabalhando AO VIVO (runs v1 + passos dos runs v2). */
function treeBody(data: TuiData, state: TuiState, now: number, fullWidth: number, height: number): TreeBody {
  const key = state.detailKey!;
  const chosen = selectedAgent(data, state);
  const split = Boolean(chosen) && fullWidth >= SPLIT_WIDTH;
  const width = Math.min(split ? fullWidth - SIDE_MIN - 3 : fullWidth, MAX_CONTENT);
  const files = data.files?.runId === chosen?.id ? data.files : undefined;
  const agents: TreeBody["agents"] = [];
  const pulse = accent(PULSE[state.frame % PULSE.length]);
  const tree = treeOf(data, key);

  const runLines = (r: RunRecord, room: number): string[] => {
    const outcome = runOutcome(r);
    const working = running(r);
    const retry = retryLabel(r, now);
    // O verde de concluído é só do card: rodada que terminou não quer dizer trabalho pronto.
    const mark = working ? pulse : outcome === "cancelled" ? muted("⊘") : outcome === "ok" ? muted("•") : retry ? warn("↻") : danger("✗");
    const who = `${mark} ${bold(oneLine(r.agent))} ${muted(`via ${r.provider}`)}`;
    const time = working ? `${accent(`rodando há ${elapsed(r, now)}`)} ${muted("·")} ${heartbeatLabel(r, now)}` : muted(`${outcome === "cancelled" ? (r.interrupted ? "interrompido ao fechar, após" : "cancelado após") : outcome === "ok" ? "rodada encerrada, durou" : r.exitCode === TIMED_OUT_EXIT ? "cortado pelo prazo após" : "falhou após"} ${elapsed(r, now)}`) + (retry ? ` ${muted("·")} ${warn(`↻ ${retry}`)}` : "");
    const at = r.id === chosen?.id;
    const lines = [clip(`${at ? `${accent("❯")} ` : ""}${who} ${muted("·")} ${time} ${muted("·")} ${oneLine((!working && lastMessage(r.output, 400)) || r.task).replace(/\*\*|`/g, "")}`, room)];
    if (r.thinking && working) lines.push(`  ${muted(fit(`✻ ${oneLine(lastMessage(r.thinking, 400))}`, room - 2))}`);
    if (r.activity && working) lines.push(`  ${muted(fit(`⎿ ${oneLine(r.activity)}`, room - 2))}`);
    if (at && !split) lines.push(...fileTreeLines(files, r.agent, state.frame, room - 4, 12).map((l) => `    ${l}`));
    return lines;
  };
  const v2Lines = (v2: HarnessRun, room: number): string[] => {
    const mark = v2.state === "done" ? ok("✓") : v2.state === "failed" ? danger("✗") : pulse;
    const lines = [clip(`${mark} ${bold("pipeline v2")} ${muted(`· ${v2.state} · tentativa ${v2.attempt}/${v2.maxAttempts} · tokens ${v2.usedTokens} ·`)} ${oneLine(v2.title)}`, room)];
    for (const step of v2.steps.slice(0, 6)) {
      const stepMark = step.status === "ok" ? "✓" : step.status === "error" ? "✗" : "…";
      lines.push(fit(`  ${stepMark} ${step.id} ${oneLine(String((step.input as { title?: string })?.title ?? ""))}`, room));
    }
    return lines;
  };
  /** Um bloco pendurado: a marca só na primeira linha, as demais alinhadas. */
  const hang = (block: string[]): string[] => block.map((l, i) => `  ${muted(i === 0 ? "⎿" : " ")}  ${l}`);

  /** Quem já tem trabalho marcado e o que falta para começar. */
  const waitingLines = (card: string | undefined, room: number): string[] =>
    (data.waiting ?? []).filter((w) => w.epic === key && w.card === card).map((w) => clip(`⏳ ${bold(oneLine(w.agent))} ${muted(`(${oneLine(w.id)}) ${oneLine(w.why)} · ${oneLine(w.task)}`)}`, room));

  const nodes = tree.children;
  const keyWidth = Math.max(0, ...nodes.map((n) => n.issue.key.length)) + 2;
  const statusWidth = Math.min(28, Math.max(0, ...nodes.map((n) => oneLine(n.issue.status).length)));
  const titleWidth = Math.max(10, width - 2 - keyWidth - statusWidth - 2);
  /** Card aberto que já teve agente e ficou sem ninguém: é o que precisa de cobrança. */
  const idleLine = ({ issue, runs, v2runs }: ChildNode): string[] => {
    if (issue.category === "done" || !runs.length || runs.some((r) => running(r) || retryLabel(r, now)) || v2runs.some((v) => !["done", "failed", "cancelled"].includes(v.state)) || data.waiting?.some((w) => w.card === issue.key)) return [];
    if (data.records.some((r) => r.epic === key && r.agent === COORDINATOR && running(r))) return [muted("⏸ sem agente agora · o coordenador está decidindo o próximo passo")];
    const since = Math.max(...runs.map((r) => Date.parse(r.startedAt) + r.durationMs));
    return [warn(fit(`⏸ não concluído e sem agente há ${fmtDuration(Math.max(0, now - since))} · c cobra o Maestro`, width - 5))];
  };
  const childLines = (node: ChildNode, mark: string): string[] => {
    const { issue, runs, v2runs } = node;
    const ordered = shownRuns(runs);
    const title = fit(oneLine(issue.summary), titleWidth);
    return [
      clip(`${mark} ${padEndVisible(bold(issue.key), keyWidth)}${padEndVisible(issue.category === "done" ? muted(title) : title, titleWidth)}  ${muted(fit(oneLine(issue.status), statusWidth))}`, width),
      ...hang(idleLine(node)),
      ...ordered.slice(0, 3).flatMap((r) => hang(runLines(r, width - 5))),
      ...(ordered.length > 3 ? hang([muted(`… +${ordered.length - 3} runs`)]) : []),
      ...waitingLines(issue.key, width - 5).flatMap((l) => hang([l])),
      ...v2runs.slice(0, 2).flatMap((v2) => hang(v2Lines(v2, width - 5))),
    ];
  };

  // O fluxo é o do card do agente escolhido; agente sem card conta no épico inteiro.
  const card = nodes.find((n) => n.runs.some((r) => r.id === chosen?.id));
  const { lead, direct } = epicRuns(tree.unassigned);
  const flowRuns = card ? [...lead, ...card.runs] : data.records.filter((r) => r.epic === key);
  const lines: string[] = chosen || data.flow?.length ? flowLines(card?.issue.key ?? key, flowRuns, data.flow, state.maestroPending > 0, now, state.frame, width, height < 32) : [];
  const place = (r: RunRecord, block: string[]) => {
    agents.push({ id: r.id, line: lines.length });
    lines.push(...block);
  };
  if (lead.length) {
    lines.push(bold("COORDENAÇÃO"));
    for (const r of lead) place(r, runLines(r, width - 2).map((l) => `  ${l}`));
    lines.push(``);
  }
  for (const { category, title, mark } of GROUPS) {
    const group = nodes.filter((n) => n.issue.category === category);
    if (!group.length) continue;
    lines.push(`${bold(title)} ${muted(String(group.length))}`);
    for (const n of group) {
      const start = lines.length;
      lines.push(...childLines(n, mark));
      let line = start + 1 + idleLine(n).length;
      for (const r of shownRuns(n.runs).slice(0, 3)) {
        agents.push({ id: r.id, line });
        line += runLines(r, width - 5).length;
      }
    }
    lines.push(``);
  }
  if (data.detail?.loading) lines.push(`${accent(SPINNER[state.frame % SPINNER.length])} ${muted("lendo os cards no quadro…")}`, ``);
  lines.push(bold("AGENTES NO ÉPICO"));
  if (!direct.length && !tree.unassignedV2.length) lines.push(muted("  nenhum agente direto no épico"));
  for (const r of direct) place(r, runLines(r, width - 2).map((l) => `  ${l}`));
  for (const l of waitingLines(undefined, width - 2)) lines.push(`  ${l}`);
  for (const v2 of tree.unassignedV2.slice(0, 3)) lines.push(...v2Lines(v2, width - 2).map((l) => `  ${l}`));
  const side = split ? (rows: number) => ({ width, lines: fileTreeLines(files, chosen!.agent, state.frame, Math.min(80, fullWidth - width - 3), rows).slice(0, rows) }) : undefined;
  return { lines, agents, side };
}
