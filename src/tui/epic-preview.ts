import { accent, bold, faint, muted, warn } from "../theme.js";
import { fmtDay } from "../epics.js";
import type { RunRecord } from "../types.js";
import { fmtDuration, PULSE } from "./format.js";
import { finishedRuns, resultLine } from "./home.js";
import type { TuiData } from "./state.js";
import { runTitle } from "./task-title.js";
import { clip, oneLine, wrapCells } from "./text.js";

/** Abaixo disto a prévia diria menos do que a tabela já diz. */
export const PREVIEW_MIN = 6;

const live = (r: RunRecord): boolean => r.status === "running" && !r.orphan;

/** O épico escolhido na lista, sem precisar abri-lo: nome inteiro, quem trabalha, o que pergunta e o que saiu. */
export function epicPreview(data: TuiData, key: string, now: number, width: number, height: number): string[] {
  if (height < PREVIEW_MIN) return [];
  const found = data.epics?.find((e) => e.epic.key === key);
  const runs = data.records.filter((r) => r.epic === key);
  const title = ` ${key} `;
  const facts = found ? [found.epic.status, `início ${fmtDay(found.epic.created)}`, found.epic.duedate ? `prazo ${fmtDay(found.epic.duedate)}` : "", found.eta ? `ETA ${fmtDay(found.eta)}` : ""].filter(Boolean).join(" · ") : data.tracker?.loading ? "lendo o Jira…" : "sem dados do tracker";
  const working = runs.filter(live).map((r) => clip(`${accent(PULSE[0])} ${bold(oneLine(r.agent))} ${muted(`${r.card ?? key} · há ${fmtDuration(now - Date.parse(r.startedAt))} ·`)} ${r.activity ? oneLine(r.activity) : runTitle(r, data.records)}`, width));
  const waiting = (data.waiting ?? []).filter((w) => w.epic === key);
  const lines = [
    `${faint("──")}${accent(title)}${faint("─".repeat(Math.max(0, width - 2 - title.length)))}`,
    ...wrapCells(oneLine(found?.epic.summary ?? key), width).slice(0, 2).map(bold),
    muted(clip(facts, width)),
    ...(data.questions ?? []).filter((q) => q.key === key).map((q) => clip(`❓ ${warn(oneLine(q.text))}`, width)),
    ...working,
    ...(waiting.length ? [muted(clip(`⏳ ${waiting.length} na fila: ${waiting.map((w) => oneLine(w.agent)).join(", ")}`, width))] : []),
    ...finishedRuns(runs, now).slice(0, 4).map((r) => resultLine(r, data.records, now, width)),
  ];
  return lines.slice(0, height);
}
