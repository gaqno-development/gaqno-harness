import { accent, bold, muted, progressBarColored } from "./theme.js";
import type { Tracker, TrackerIssue } from "./tracker.js";

/**
 * Épicos em andamento associados ao usuário da credencial, com o
 * progresso das filhas (done × total pela categoria do status).
 * É a leitura viva do tracker que alimenta o comando `epics` e a
 * seção de épicos do board.
 */
export interface EpicProgress {
  epic: TrackerIssue;
  childrenTotal: number;
  childrenDone: number;
}

export async function fetchEpicsProgress(tracker: Tracker): Promise<EpicProgress[]> {
  const epics = await tracker.listMyInProgressEpics();
  const result: EpicProgress[] = [];
  for (const epic of epics) {
    const children = await tracker.listEpicChildren(epic.key);
    result.push({
      epic,
      childrenTotal: children.length,
      childrenDone: children.filter((c) => c.category === "done").length,
    });
  }
  return result;
}

export function renderEpics(epics: EpicProgress[]): string {
  if (!epics.length) return "Nenhum épico em andamento associado a você no tracker.";
  const lines = [`${bold("ÉPICOS EM ANDAMENTO")} ${muted(`(${epics.length})`)}`, ``];
  for (const { epic, childrenTotal, childrenDone } of epics) {
    const progress = childrenTotal ? `${progressBarColored(childrenDone, childrenTotal)} ${childrenDone}/${childrenTotal} filhas` : muted("sem filhas");
    lines.push(`${accent("▸")} ${bold(epic.key)} ${muted(`· ${epic.status} ·`)} ${progress}`);
    lines.push(`  ${epic.summary}`);
  }
  return lines.join("\n");
}
