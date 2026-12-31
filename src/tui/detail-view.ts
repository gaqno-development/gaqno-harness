import type { HarnessRun } from "../contract.js";
import { fmtDayFull } from "../epics.js";
import { machineLine } from "../sysinfo.js";
import { accent, bold, dim, muted, progressBarColored, statusDot, warn } from "../theme.js";
import { epicTree, lastMessage } from "../tree.js";
import type { RunRecord } from "../types.js";
import { elapsed, fmtDuration, heartbeat, SPINNER } from "./format.js";
import { chatLines } from "./panels.js";
import type { TuiData, TuiState } from "./state.js";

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
