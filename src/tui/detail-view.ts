import type { HarnessRun } from "../contract.js";
import { fmtDayFull } from "../epics.js";
import { machineText } from "../sysinfo.js";
import { accent, bold, danger, faint, muted, ok, padEndVisible, progressBarColored } from "../theme.js";
import type { TrackerIssue } from "../tracker.js";
import { epicTree, lastMessage, type ChildNode } from "../tree.js";
import { runOutcome, type RunRecord } from "../types.js";
import { detailUi, waitingRuns } from "./detail-state.js";
import { approvalBody, detailFooter, logBody, tabsLine } from "./detail-tabs.js";
import { dockLines, workingLine } from "./dock.js";
import { elapsed, heartbeatLabel, PULSE, SPINNER } from "./format.js";
import type { TuiData, TuiState } from "./state.js";
import { clip, fit, oneLine, spread } from "./text.js";

/** Largura de leitura: em tela larga, título e status não ficam em pontas opostas. */
const MAX_CONTENT = 120;

/** A tela do épico em três faixas: cabeçalho e pé fixos, corpo da aba rolável na altura que sobra. */
function detailLayout(data: TuiData, state: TuiState, now: number, fullWidth: number, height: number) {
  const ui = detailUi(state);
  const width = Math.max(20, fullWidth - 1); // a última coluna fica livre para o ESC[K do redraw
  const header = [...detailHeader(data, state, ui.tab === 1, width), tabsLine(ui, waitingRuns(data).length), ``];
  const content =
    ui.tab === 2 ? approvalBody(data, ui) : ui.tab === 3 ? logBody(data.detail?.events, data.detail?.v2runs ?? []) : treeBody(data, state, now, Math.min(width, MAX_CONTENT));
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
  return { header, body, footer, page, max, start: ui.tab === 3 ? max - scroll : scroll };
}

/** O quanto a aba aberta rola: o applyDetailKey usa pra não passar das pontas. */
export function detailScroll(data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): { max: number; page: number } {
  const { max, page } = detailLayout(data, state, now, width, height);
  return { max, page };
}

export function renderEpicDetail(data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): string {
  const { header, body, footer, page, max, start } = detailLayout(data, state, now, width, height);
  if (max > 0) header[header.length - 2] += muted(`  linhas ${start + 1} a ${start + page} de ${body.length}`);
  return [...header, ...body.slice(start, start + page), ...footer].join("\n");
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
  { category: "indeterminate", title: "EM ANDAMENTO", mark: accent("◐") },
  { category: "new", title: "A FAZER", mark: muted("○") },
  { category: "done", title: "CONCLUÍDAS", mark: ok("✓") },
];

/** Aba [1]: filhas e os agentes trabalhando AO VIVO (runs v1 + passos dos runs v2). */
function treeBody(data: TuiData, state: TuiState, now: number, width: number): string[] {
  const key = state.detailKey!;
  const pulse = accent(PULSE[state.frame % PULSE.length]);
  const tree = epicTree(data.detail?.children ?? [], data.records.filter((r) => r.epic === key), data.detail?.v2runs ?? [], key);

  const runLines = (r: RunRecord, room: number): string[] => {
    const outcome = runOutcome(r);
    const running = r.status === "running";
    const mark = running ? pulse : outcome === "cancelled" ? muted("⊘") : outcome === "ok" ? ok("✓") : danger("✗");
    const who = `${mark} ${bold(oneLine(r.agent))} ${muted(`via ${r.provider}`)}`;
    const time = running ? `${accent(`rodando há ${elapsed(r, now)}`)} ${muted("·")} ${heartbeatLabel(r, now)}` : muted(elapsed(r, now));
    const lines = [clip(`${who} ${muted("·")} ${time} ${muted("·")} ${oneLine((!running && lastMessage(r.output, 400)) || r.task).replace(/\*\*|`/g, "")}`, room)];
    if (r.thinking) lines.push(`  ${muted(fit(`✻ ${oneLine(lastMessage(r.thinking, 400))}`, room - 2))}`);
    if (r.activity && (running || !r.thinking)) lines.push(`  ${muted(fit(`⎿ ${oneLine(r.activity)}`, room - 2))}`);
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

  const nodes = tree.children;
  const keyWidth = Math.max(0, ...nodes.map((n) => n.issue.key.length)) + 2;
  const statusWidth = Math.min(28, Math.max(0, ...nodes.map((n) => oneLine(n.issue.status).length)));
  const titleWidth = Math.max(10, width - 2 - keyWidth - statusWidth - 2);
  const childLines = ({ issue, runs, v2runs }: ChildNode, mark: string): string[] => {
    const ordered = [...runs.filter((r) => r.status === "running"), ...runs.filter((r) => r.status !== "running").reverse()];
    const title = fit(oneLine(issue.summary), titleWidth);
    return [
      clip(`${mark} ${padEndVisible(bold(issue.key), keyWidth)}${padEndVisible(issue.category === "done" ? muted(title) : title, titleWidth)}  ${muted(fit(oneLine(issue.status), statusWidth))}`, width),
      ...ordered.slice(0, 3).flatMap((r) => hang(runLines(r, width - 5))),
      ...(ordered.length > 3 ? hang([muted(`… +${ordered.length - 3} runs`)]) : []),
      ...v2runs.slice(0, 2).flatMap((v2) => hang(v2Lines(v2, width - 5))),
    ];
  };

  const lines: string[] = [];
  for (const { category, title, mark } of GROUPS) {
    const group = nodes.filter((n) => n.issue.category === category);
    if (group.length) lines.push(`${bold(title)} ${muted(String(group.length))}`, ...group.flatMap((n) => childLines(n, mark)), ``);
  }
  const running = tree.unassigned.filter((r) => r.status === "running");
  const finished = tree.unassigned.filter((r) => r.status !== "running").slice(-4).reverse();
  lines.push(bold("AGENTES NO ÉPICO"));
  if (!running.length && !finished.length && !tree.unassignedV2.length) lines.push(muted("  nenhum agente direto no épico"));
  for (const r of [...running, ...finished]) lines.push(...runLines(r, width - 2).map((l) => `  ${l}`));
  for (const v2 of tree.unassignedV2.slice(0, 3)) lines.push(...v2Lines(v2, width - 2).map((l) => `  ${l}`));
  return lines;
}
