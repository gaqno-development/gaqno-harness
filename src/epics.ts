import { accent, bold, muted, progressBarColored } from "./theme.js";
import { boardJql, type BoardStatus, type JiraBoard } from "./boards.js";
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
  /** Todas as filhas, quando a leitura do quadro já as traz. */
  children?: TrackerIssue[];
  /** As filhas que ainda não acabaram: é o que o Maestro tem para despachar. */
  open?: TrackerIssue[];
  /** ETA estimada (ISO) pelo ritmo das filhas desde o início; undefined sem base de cálculo. */
  eta?: string;
}

/**
 * ETA honesta: projeta o ritmo observado (filhas concluídas ÷ dias
 * desde a criação) sobre o que falta. Sem filha concluída, sem ritmo —
 * sem ETA (nada de chute disfarçado de data).
 */
export function estimateEta(createdIso: string | undefined, done: number, total: number, now = Date.now()): string | undefined {
  // done < 2 não é ritmo, é um evento só: 1/12 em 23 dias "projetava" a ETA pra 9 meses depois.
  if (!createdIso || total === 0 || done < 2 || done >= total) return undefined;
  const daysElapsed = Math.max(1, (now - Date.parse(createdIso)) / 86_400_000);
  const ratePerDay = done / daysElapsed;
  if (ratePerDay <= 0) return undefined;
  return new Date(now + ((total - done) / ratePerDay) * 86_400_000).toISOString();
}

export const fmtDay = (iso?: string): string =>
  iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "—";
export const fmtDayFull = (iso?: string): string => (iso ? new Date(iso).toLocaleDateString("pt-BR") : "—");

const withChildren = async (tracker: Tracker, epic: TrackerIssue): Promise<EpicProgress> => {
  const children = await tracker.listEpicChildren(epic.key);
  const childrenDone = children.filter((c) => c.category === "done").length;
  return { epic, childrenTotal: children.length, childrenDone, open: children.filter((c) => c.category !== "done"), eta: estimateEta(epic.created, childrenDone, children.length) };
};

export async function fetchEpicsProgress(tracker: Tracker): Promise<EpicProgress[]> {
  const result: EpicProgress[] = [];
  for (const epic of await tracker.listMyInProgressEpics()) result.push(await withChildren(tracker, epic));
  return result;
}

/** Os épicos abertos de um projeto, de qualquer pessoa. Projeto que não usa épico mostra os cards abertos. */
export async function fetchProject(tracker: Tracker & { search(jql: string): Promise<TrackerIssue[]> }, project: string): Promise<EpicProgress[]> {
  const open = (kind: string) => tracker.search(`project = "${project}" AND ${kind} AND statusCategory != Done ORDER BY updated DESC`);
  // Um site sem o tipo Epic recusa a consulta; se o motivo for outro, a de cards falha igual e aparece.
  const epics = await open("issuetype = Epic").catch(() => []);
  if (epics.length) return Promise.all(epics.map((epic) => withChildren(tracker, epic)));
  return (await open("issuetype not in subTaskIssueTypes()")).map((epic) => ({ epic, childrenTotal: 0, childrenDone: 0, open: [] }));
}

/** Lê os quadros ao mesmo tempo. Um que falha aparece com o motivo e não derruba os outros. */
export async function fetchBoards(tracker: Tracker & { search(jql: string): Promise<TrackerIssue[]> }, boards: JiraBoard[]): Promise<{ epics: EpicProgress[]; boards: BoardStatus[] }> {
  const read = await Promise.all(
    boards.map(async (board) => {
      const jql = boardJql(board);
      const status: BoardStatus = { projeto: board.projeto, nome: board.nome ?? board.projeto, jql };
      try {
        const epics: EpicProgress[] = [];
        for (const epic of await tracker.search(jql)) epics.push(await withChildren(tracker, epic));
        return { epics, status };
      } catch (err) {
        return { epics: [], status: { ...status, error: `projeto ${board.projeto}: ${(err as Error).message}` } };
      }
    }),
  );
  return { epics: read.flatMap((r) => r.epics), boards: read.map((r) => r.status) };
}

export function renderEpics(epics: EpicProgress[]): string {
  if (!epics.length) return "Nenhum épico em andamento associado a você no tracker.";
  const lines = [`${bold("ÉPICOS EM ANDAMENTO")} ${muted(`(${epics.length})`)}`, ``];
  for (const { epic, childrenTotal, childrenDone, eta } of epics) {
    const progress = childrenTotal ? `${progressBarColored(childrenDone, childrenTotal)} ${childrenDone}/${childrenTotal} filhas` : muted("sem filhas");
    const dates = epic.created ? muted(` · início ${fmtDay(epic.created)}${eta ? ` · ETA ${fmtDay(eta)}` : ""}${epic.duedate ? ` · prazo ${fmtDay(epic.duedate)}` : ""}`) : "";
    lines.push(`${accent("▸")} ${bold(epic.key)} ${muted(`· ${epic.status} ·`)} ${progress}${dates}`);
    lines.push(`  ${epic.summary}`);
  }
  return lines.join("\n");
}
