import type { HarnessRun } from "../contract.js";
import { accent, bold, danger, muted, padEndVisible, selected as selectedStyle, visibleWidth, warn } from "../theme.js";
import { overSoftLimit, QUOTA_SOFT_LIMIT } from "../failover.js";
import { lastMessage } from "../tree.js";
import { latestLimits } from "../usage.js";
import { runOutcome, STEP_TIMEOUT_MS, type RunRecord } from "../types.js";
import { fmtDuration, heartbeat, heartbeatLabel, retryLabel, SPINNER } from "./format.js";
import { dockLines, workingLine } from "./dock.js";
import { header } from "./header.js";
import { markdownLines } from "./markdown.js";
import { runTitle } from "./task-title.js";
import { scrollWindow, type ScrollState } from "./scroll.js";
import { clip, fit, oneLine, wrapItems } from "./text.js";
import type { CancelTarget, TuiData, TuiState } from "./state.js";

const WINDOW_NAME = { five_hour: "janela de 5 horas", seven_day: "janela de 7 dias", month: "janela do mês" } as const;
const FAILURE_WINDOW_MS = 24 * 60 * 60_000;
const ACTIVE_V2 = new Set(["queued", "planning", "running", "verifying"]);

export interface AttentionItem {
  kind: "permission" | "question" | "approval" | "stuck" | "failure" | "quota";
  id: string;
  epicKey?: string;
  title: string;
  detail: string;
  text?: string;
  task?: string;
  since: string;
  card?: string;
  agent?: string;
  run?: HarnessRun;
}

const isRecent = (iso: string, now: number) => now - Date.parse(iso) <= FAILURE_WINDOW_MS;
const isStuckV2 = (r: HarnessRun, now: number) => ACTIVE_V2.has(r.state) && now - Date.parse(r.updatedAt) > STEP_TIMEOUT_MS;
const endedAt = (r: RunRecord) => r.updatedAt ?? r.startedAt;

const targetOf = (r: RunRecord) => r.card ?? r.epic;

const REJECTED = "rejeitado no Approval Gate";

const epicOfItem = (itemKey: string, epics: TuiData["epics"]): string =>
  (epics ?? []).find((e) => e.epic.key === itemKey || [...(e.children ?? []), ...(e.open ?? [])].some((c) => c.key === itemKey))?.epic.key ?? itemKey;

const solved = (failed: RunRecord, records: RunRecord[]): boolean =>
  targetOf(failed) !== undefined && records.some((r) => r.agent === failed.agent && targetOf(r) === targetOf(failed) && r.startedAt > failed.startedAt && runOutcome(r) === "ok");

export const retryRequest = ({ epicKey, detail, title, task }: AttentionItem): string =>
  `Refaça este trabalho que falhou${epicKey ? ` no ${epicKey}` : ""}. Se o motivo for do agente ou do provedor dele, escolha outro agente que dê conta. Confira antes se alguém já refez.\nFalhou: ${detail}\nTarefa: ${task ?? title}`;

export function boardV2Runs(runs: HarnessRun[], now: number, recent = 10): HarnessRun[] {
  return runs.filter((r, i) => i < recent || r.state === "waiting_approval" || ACTIVE_V2.has(r.state) || (r.state === "failed" && isRecent(r.updatedAt, now)));
}

export function attentionItems(data: Pick<TuiData, "records" | "v2runs" | "questions" | "permissions" | "dismissed"> & Partial<Pick<TuiData, "epics">>, now: number): AttentionItem[] {
  const v2 = data.v2runs ?? [];
  const fromV2 = (kind: AttentionItem["kind"], r: HarnessRun, detail: string): AttentionItem => ({ kind, id: r.runId, epicKey: r.itemKey, title: r.title, detail, since: r.updatedAt });
  const fromRun = (kind: AttentionItem["kind"], r: RunRecord, detail: string): AttentionItem => ({ kind, id: r.id, epicKey: r.epic, title: runTitle(r, data.records), detail: `${r.agent} via ${r.provider} · ${detail}`, text: kind === "failure" ? lastMessage(r.output, Infinity) : undefined, task: kind === "failure" ? r.task : undefined, since: endedAt(r) });
  const oldestFirst = (a: AttentionItem, b: AttentionItem) => a.since.localeCompare(b.since);
  const approvals = v2
    .filter((r) => r.state === "waiting_approval")
    .map((r): AttentionItem => {
      const epicKey = epicOfItem(r.itemKey, data.epics);
      return { ...fromV2("approval", r, `${r.agent ?? "pipeline v2"} · espera a sua aprovação`), epicKey, card: epicKey === r.itemKey ? undefined : r.itemKey, agent: r.agent, run: r };
    });
  const stuck = [
    ...data.records.filter((r) => ["stuck", "orphan"].includes(heartbeat(r, now).level)).map((r) => fromRun("stuck", r, heartbeatLabel(r, now))),
    ...v2.filter((r) => isStuckV2(r, now)).map((r) => fromV2("stuck", r, `pipeline v2 · parado em ${r.state}`)),
  ];
  const resumed = new Set(data.records.map((r) => r.continues));
  const seen = new Set(data.dismissed);
  const failures = [
    ...data.records.filter((r) => runOutcome(r) === "failed" && !(r.retry && r.retry.at > now) && !resumed.has(r.id) && !solved(r, data.records) && isRecent(endedAt(r), now)).map((r) => fromRun("failure", r, lastMessage(r.output) || `exit ${r.exitCode}`)),
    ...v2.filter((r) => r.state === "failed" && r.error !== REJECTED && isRecent(r.updatedAt, now)).map((r) => fromV2("failure", r, `pipeline v2 · tentativa ${r.attempt}/${r.maxAttempts}`)),
  ].filter((item) => !seen.has(item.id));
  const permissions = (data.permissions ?? []).map((p): AttentionItem => ({ kind: "permission", id: p.key, epicKey: p.epic, title: `${p.agent} pede para usar ${p.toolName}`, detail: p.description || "Enter mostra o pedido inteiro", text: p.description, since: p.since }));
  const questions = (data.questions ?? []).map((q): AttentionItem => ({ kind: "question", id: q.id, epicKey: q.key, title: q.text, text: q.text, detail: "s: sim · n: não · Enter: escrever a resposta", since: q.ts }));
  const quota = [...latestLimits(data.records, now)].flatMap(([provider, limits]) =>
    overSoftLimit(provider, data.records, now).map((w): AttentionItem => ({
      kind: "quota",
      id: `quota:${provider}:${w.id}`,
      title: `${provider} em ${Math.round(w.used * 100)}% da ${WINDOW_NAME[w.id]}`,
      detail: `despachos novos dos agentes dele vão para outro provedor conectado abaixo de ${Math.round(QUOTA_SOFT_LIMIT * 100)}%, se houver`,
      since: new Date(limits.at).toISOString(),
    })),
  );
  return [...permissions, ...questions.sort(oldestFirst), ...approvals.sort(oldestFirst), ...stuck.sort(oldestFirst), ...failures.sort(oldestFirst).reverse(), ...quota];
}

export const approvalQueue = (items: AttentionItem[]): AttentionItem[] => items.filter((i) => i.kind === "approval");

export const approvalTarget = (queue: AttentionItem[], selectedEpic: string | undefined): AttentionItem | undefined =>
  queue.find((i) => i.epicKey === selectedEpic) ?? queue[0];

export function cancelTargets(records: RunRecord[], epicKey: string | undefined, now: number): CancelTarget[] {
  return records
    .filter((r) => (r.status === "running" || retryLabel(r, now)) && r.epic !== undefined && r.epic === epicKey)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((r) => ({ id: r.id, label: `${r.agent} via ${r.provider}, ${retryLabel(r, now) ?? `rodando há ${fmtDuration(now - Date.parse(r.startedAt))}`}: ${r.task.split("\n")[0].slice(0, 40)}` }));
}

export function promptLine(state: TuiState): string | undefined {
  const { confirm, notice } = state;
  if (confirm?.kind === "quit") return warn(`Sair interrompe ${confirm.count} agente(s); quem trabalha num épico volta quando você abrir de novo. s ou Ctrl+C: sair mesmo assim · outra tecla: ficar`);
  if (confirm?.kind === "cancel") {
    const { targets, index } = confirm;
    const several = targets.length > 1 ? ` · x: próximo (${index + 1} de ${targets.length})` : "";
    return `${warn("Cancelar?")} s: sim${several} · outra tecla: não · ${bold(targets[index].label)}`;
  }
  return notice ? warn(notice) : undefined;
}

const GROUPS: { kind: AttentionItem["kind"]; title: string }[] = [
  { kind: "permission", title: "AGENTE PARADO: PEDE PERMISSÃO" },
  { kind: "question", title: "O MAESTRO PERGUNTOU" },
  { kind: "approval", title: "ESPERANDO A SUA APROVAÇÃO" },
  { kind: "stuck", title: "EMPACADOS" },
  { kind: "failure", title: "FALHAS DAS ÚLTIMAS 24H" },
  { kind: "quota", title: "PROVEDOR PERTO DO LIMITE DO PLANO" },
];
const MIN_DOCK = 6;
const MAX_TEXT = 110;

function fullText(item: AttentionItem, titleWidth: number, width: number): string[] {
  const title = oneLine(item.title);
  const text = item.text?.trim() ?? "";
  const same = oneLine(text) === title;
  const titleCut = fit(title, titleWidth) !== title;
  const blocks = same ? [titleCut || text.includes("\n") ? text : ""] : [titleCut ? title : "", item.detail.endsWith(text) && visibleWidth(item.detail) < width - 30 ? "" : text];
  return blocks.filter(Boolean).flatMap((block, i) => [...(i ? [``] : []), ...markdownLines(block, Math.max(20, Math.min(MAX_TEXT, width - 6)))]);
}

interface Layout {
  lines: string[];
  scroll: ScrollState;
}

function layout(data: TuiData, state: TuiState, now: number, fullWidth: number, height: number): Layout {
  const width = Math.max(20, fullWidth - 1);
  const items = attentionItems(data, now);
  const at = Math.min(state.attentionSelected, Math.max(0, items.length - 1));
  const head = header("attention", data, width, height, items.length, "", false);
  const titleWidth = Math.max(20, width - 32);
  const chosen = items[at];
  const text = chosen ? fullText(chosen, titleWidth, width) : [];
  const wanted = Math.min(items.length * 2 + GROUPS.length * 2 + text.length, height - head.length - MIN_DOCK);
  const keys = chosen?.kind === "failure" ? ["r: refazer", "d: dispensar", "D: dispensar todas"] : chosen?.kind === "quota" ? [] : ["s/n: responder sim ou não"];
  const hints = (reading: boolean) => wrapItems([...(reading ? ["PgUp/PgDn: ler o resto"] : []), "↑/↓: escolher", "Enter: abrir", ...keys, "Tab: próxima aba", "Esc: voltar", ": approve <id>, stop <id>", "q: sair"], width);
  const dockFor = (reading: boolean) => dockLines(state, SPINNER[state.frame % SPINNER.length], width, hints(reading), Math.max(2, height - head.length - Math.max(1, wanted)), 4, workingLine(data, now));
  let dock = dockFor(false);
  const pageFor = () => Math.max(1, height - head.length - dock.length - 5);
  const reading = text.length > pageFor();
  if (reading) dock = dockFor(true);
  const top = state.attentionScroll?.id === chosen?.id ? state.attentionScroll?.top : undefined;
  const page = scrollWindow(text, { top, page: 1, max: 0 }, reading ? pageFor() : Math.max(1, text.length), false);

  const body: string[] = [];
  let from = 0;
  let to = 0;
  for (const { kind, title } of GROUPS) {
    const group = items.filter((item) => item.kind === kind);
    if (!group.length) continue;
    if (body.length) body.push(``);
    const paint = ["approval", "question"].includes(kind) ? accent : ["stuck", "permission", "quota"].includes(kind) ? warn : danger;
    const groupAt = body.length;
    body.push(`${paint(title)} ${muted(`(${group.length})`)}`);
    for (const item of group) {
      const isSelected = item === chosen;
      if (isSelected) from = item === group[0] ? groupAt : body.length;
      const row = `${isSelected ? "❯" : " "} ${padEndVisible(item.epicKey ?? "(sem épico)", 13)} ${fit(oneLine(item.title), titleWidth)} ${muted(`· há ${fmtAge(now - Date.parse(item.since))}`)}`;
      body.push(clip(isSelected ? selectedStyle(row) : row, width));
      if (isSelected && text.length) body.push(...page.visible.map((l) => `     ${l}`), ...(page.position ? [`     ${muted(page.position)}`] : []));
      body.push(clip(`  ${muted("⎿")}  ${item.detail} ${muted(`· ${item.id}`)}`, width));
      if (isSelected) to = body.length;
    }
  }
  if (!items.length) body.push(muted("Nada precisa de você agora."));
  const room = Math.max(1, height - head.length - dock.length);
  const cut = body.length > room;
  const visible = cut ? Math.max(1, room - 1) : room;
  const start = cut ? Math.max(0, Math.min(from, to - visible)) : 0;
  const lines = [...head, ...body.slice(start, start + visible), ...(cut ? [muted(`item ${at + 1} de ${items.length}`)] : [])];
  if (Number.isFinite(height)) while (lines.length + dock.length < height) lines.push(``);
  return { lines: [...lines, ...dock], scroll: { ...page.scroll, top } };
}

export const renderAttention = (data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): string => layout(data, state, now, width, height).lines.join("\n");

export function attentionScroll(data: TuiData, state: TuiState, now: number, width: number, height: number): { id?: string; scroll: ScrollState } {
  const items = attentionItems(data, now);
  const id = items[Math.min(state.attentionSelected, items.length - 1)]?.id;
  return { id, scroll: layout(data, state, now, width, height).scroll };
}

function fmtAge(ms: number): string {
  const min = Math.floor(ms / 60_000);
  return min < 60 ? `${min}min` : min < 48 * 60 ? `${Math.floor(min / 60)}h` : `${Math.floor(min / 1440)}d`;
}
