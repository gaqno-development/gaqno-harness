import type { HarnessRun } from "../contract.js";
import { accent, bold, danger, muted, padEndVisible, selected as selectedStyle, visibleWidth, warn } from "../theme.js";
import { lastMessage } from "../tree.js";
import { runOutcome, STEP_TIMEOUT_MS, type RunRecord } from "../types.js";
import { fmtDuration, heartbeat, heartbeatLabel, retryLabel, SPINNER } from "./format.js";
import { dockLines, workingLine } from "./dock.js";
import { header } from "./header.js";
import { markdownLines } from "./markdown.js";
import { runTitle } from "./task-title.js";
import { clip, fit, oneLine } from "./text.js";
import type { CancelTarget, TuiData, TuiState } from "./state.js";

const FAILURE_WINDOW_MS = 24 * 60 * 60_000;
const ACTIVE_V2 = new Set(["queued", "planning", "running", "verifying"]);

export interface AttentionItem {
  kind: "permission" | "question" | "approval" | "stuck" | "failure";
  id: string;
  /** O épico (ou card) que o Enter abre; ausente quando o run não tem épico. */
  epicKey?: string;
  title: string;
  detail: string;
  /** Desde quando espera (ISO). */
  since: string;
}

const isRecent = (iso: string, now: number) => now - Date.parse(iso) <= FAILURE_WINDOW_MS;
const isStuckV2 = (r: HarnessRun, now: number) => ACTIVE_V2.has(r.state) && now - Date.parse(r.updatedAt) > STEP_TIMEOUT_MS;
const endedAt = (r: RunRecord) => r.updatedAt ?? r.startedAt;

/** Os runs v2 que o board carrega: os mais novos e, além do corte, todo run que ainda pede atenção. */
export function boardV2Runs(runs: HarnessRun[], now: number, recent = 10): HarnessRun[] {
  return runs.filter((r, i) => i < recent || r.state === "waiting_approval" || ACTIVE_V2.has(r.state) || (r.state === "failed" && isRecent(r.updatedAt, now)));
}

/**
 * O que precisa do usuário, na ordem em que ele deve olhar: aprovações
 * (a mais antiga primeiro, é quem espera há mais tempo), runs empacados
 * ou órfãos, e as falhas das últimas 24h (a mais nova primeiro). O
 * tamanho da lista é o número do badge; filtre por \`kind\` pra separar.
 */
export function attentionItems(data: Pick<TuiData, "records" | "v2runs" | "questions" | "permissions">, now: number): AttentionItem[] {
  const v2 = data.v2runs ?? [];
  const fromV2 = (kind: AttentionItem["kind"], r: HarnessRun, detail: string): AttentionItem => ({ kind, id: r.runId, epicKey: r.itemKey, title: r.title, detail, since: r.updatedAt });
  const fromRun = (kind: AttentionItem["kind"], r: RunRecord, detail: string): AttentionItem => ({ kind, id: r.id, epicKey: r.epic, title: runTitle(r, data.records), detail: `${r.agent} via ${r.provider} · ${detail}`, since: endedAt(r) });
  const oldestFirst = (a: AttentionItem, b: AttentionItem) => a.since.localeCompare(b.since);
  const approvals = v2.filter((r) => r.state === "waiting_approval").map((r) => fromV2("approval", r, "pipeline v2 · espera a sua aprovação"));
  const stuck = [
    ...data.records.filter((r) => ["stuck", "orphan"].includes(heartbeat(r, now).level)).map((r) => fromRun("stuck", r, heartbeatLabel(r, now))),
    ...v2.filter((r) => isStuckV2(r, now)).map((r) => fromV2("stuck", r, `pipeline v2 · parado em ${r.state}`)),
  ];
  // Quem vai ser retomado sozinho, ou já foi, ainda não precisa da pessoa.
  const resumed = new Set(data.records.map((r) => r.continues));
  const failures = [
    ...data.records.filter((r) => runOutcome(r) === "failed" && !(r.retry && r.retry.at > now) && !resumed.has(r.id) && isRecent(endedAt(r), now)).map((r) => fromRun("failure", r, lastMessage(r.output) || `exit ${r.exitCode}`)),
    ...v2.filter((r) => r.state === "failed" && isRecent(r.updatedAt, now)).map((r) => fromV2("failure", r, `pipeline v2 · tentativa ${r.attempt}/${r.maxAttempts}`)),
  ];
  const permissions = (data.permissions ?? []).map((p): AttentionItem => ({ kind: "permission", id: p.key, epicKey: p.epic, title: `${p.agent} pede para usar ${p.toolName}`, detail: p.description || "Enter mostra o pedido inteiro", since: p.since }));
  const questions = (data.questions ?? []).map((q): AttentionItem => ({ kind: "question", id: q.id, epicKey: q.key, title: q.text, detail: "s: sim · n: não · Enter: escrever a resposta", since: q.ts }));
  return [...permissions, ...questions.sort(oldestFirst), ...approvals.sort(oldestFirst), ...stuck.sort(oldestFirst), ...failures.sort(oldestFirst).reverse()];
}

/** Os runs do épico, rodando ou à espera de nova tentativa, que a tecla x pode cancelar, o mais recente primeiro. */
export function cancelTargets(records: RunRecord[], epicKey: string | undefined, now: number): CancelTarget[] {
  return records
    .filter((r) => (r.status === "running" || retryLabel(r, now)) && r.epic !== undefined && r.epic === epicKey)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((r) => ({ id: r.id, label: `${r.agent} via ${r.provider}, ${retryLabel(r, now) ?? `rodando há ${fmtDuration(now - Date.parse(r.startedAt))}`}: ${r.task.split("\n")[0].slice(0, 40)}` }));
}

/** A pergunta ou o aviso aberto, pra última linha da tela. */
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
];
const VISIBLE = 10;

/** A fila de atenção (tecla g): o que precisa do usuário, de qualquer épico. */
export function renderAttention(data: TuiData, state: TuiState, now: number, fullWidth = 100, height = Infinity): string {
  const width = Math.max(20, fullWidth - 1);
  const items = attentionItems(data, now);
  const at = Math.min(state.attentionSelected, Math.max(0, items.length - 1));
  const lines = header("attention", data, width, height, items.length, "", false);
  if (!items.length) lines.push(muted("Nada precisa de você agora."), ``);
  // Janela em volta da seleção: fila longa não empurra o item escolhido pra fora da tela.
  const from = Math.max(0, Math.min(at - VISIBLE + 1, items.length - VISIBLE));
  for (const { kind, title } of GROUPS) {
    const group = items.filter((item) => item.kind === kind);
    const shown = group.filter((item) => items.indexOf(item) >= from && items.indexOf(item) < from + VISIBLE);
    if (!shown.length) continue;
    lines.push(`${["approval", "question"].includes(kind) ? accent(title) : kind === "stuck" || kind === "permission" ? warn(title) : danger(title)} ${muted(`(${group.length})`)}`);
    for (const item of shown) {
      const isSelected = items.indexOf(item) === at;
      const row = `${isSelected ? "❯" : " "} ${padEndVisible(item.epicKey ?? "(sem épico)", 13)} ${fit(oneLine(item.title), Math.max(20, Math.min(100, width - 32)))} ${muted(`· há ${fmtAge(now - Date.parse(item.since))}`)}`;
      lines.push(isSelected ? selectedStyle(row) : row, clip(`  ${muted("⎿")}  ${item.detail} ${muted(`· ${item.id}`)}`, width));
      // A pergunta escolhida aparece inteira: ninguém responde o que não leu.
      if (isSelected && item.kind === "question" && visibleWidth(row) >= width - 30) lines.push(...markdownLines(oneLine(item.title), Math.max(20, width - 6)).map((l) => `     ${l}`));
    }
    lines.push(``);
  }
  if (items.length > VISIBLE) lines.push(muted(`mostrando ${from + 1} a ${from + VISIBLE} de ${items.length}`), ``);
  const dock = dockLines(state, SPINNER[state.frame % SPINNER.length], width, ["Tab: próxima aba · ↑/↓: navegar · Enter: abrir · s/n: responder sim ou não · Esc: voltar · : approve <id>, stop <id> · q: sair"], Math.max(2, height - lines.length), undefined, workingLine(data, now));
  if (Number.isFinite(height)) while (lines.length + dock.length < height) lines.push(``);
  return [...lines, ...dock].join("\n");
}

function fmtAge(ms: number): string {
  const min = Math.floor(ms / 60_000);
  return min < 60 ? `${min}min` : min < 48 * 60 ? `${Math.floor(min / 60)}h` : `${Math.floor(min / 1440)}d`;
}
