import { spawn } from "node:child_process";
import { renderEpics, type EpicProgress } from "./epics.js";
import { machineLine, resourcesLabel } from "./sysinfo.js";
import { accent, bold, dim, muted } from "./theme.js";
import { runOutcome, type RunRecord } from "./types.js";

/**
 * A segunda visão do CLI: o quadro de épicos. Sem daemon e sem banco:
 * o quadro é uma projeção dos run records (.harness/runs/) agrupados
 * por épico, mais os commits recentes do repo atual. `--watch` só
 * redesenha a projeção a cada poucos segundos.
 */
/** A linha do board: um épico (do tracker ou só local) com nome, agentes e custo. */
export interface BoardRow {
  key: string;
  name: string;
  status?: string;
  done: number;
  total: number;
  agentsRunning: string[];
  agentsUsed: string[];
  costUsd: number;
  tokens: number;
  lastActivity: string;
  eta?: string;
  created?: string;
}

export type SortKey = "activity" | "progress" | "cost" | "agents" | "name";
export const SORT_KEYS: SortKey[] = ["activity", "progress", "cost", "agents", "name"];

export function boardRows(records: RunRecord[], epics?: EpicProgress[]): BoardRow[] {
  const rows = new Map<string, BoardRow>();
  const runsByEpic = groupRunsByEpic(records);
  for (const { epic, childrenTotal, childrenDone, eta } of epics ?? []) {
    rows.set(epic.key, {
      key: epic.key,
      name: epic.summary,
      status: epic.status,
      done: childrenDone,
      total: childrenTotal,
      agentsRunning: [],
      agentsUsed: [],
      costUsd: 0,
      tokens: 0,
      lastActivity: epic.updated ?? epic.created ?? "1970-01-01T00:00:00.000Z",
      eta,
      created: epic.created,
    });
  }
  for (const [key, runs] of runsByEpic) {
    const row = rows.get(key) ?? {
      key,
      name: key,
      done: runs.filter((r) => runOutcome(r) === "ok").length,
      total: runs.filter((r) => runOutcome(r) !== "cancelled").length,
      agentsRunning: [],
      agentsUsed: [],
      costUsd: 0,
      tokens: 0,
      lastActivity: "1970-01-01T00:00:00.000Z",
    };
    for (const run of runs) {
      if (!row.agentsUsed.includes(run.agent)) row.agentsUsed.push(run.agent);
      if (run.status === "running" && !run.orphan && !row.agentsRunning.includes(run.agent)) row.agentsRunning.push(run.agent);
      row.costUsd += run.costUsd ?? 0;
      row.tokens += run.tokensUsed ?? 0;
      if (run.startedAt > row.lastActivity) row.lastActivity = run.startedAt;
    }
    rows.set(key, row);
  }
  return [...rows.values()];
}

export function sortRows(rows: BoardRow[], key: SortKey, dir: 1 | -1): BoardRow[] {
  const ratio = (r: BoardRow) => (r.total ? r.done / r.total : -1);
  const comparators: Record<SortKey, (a: BoardRow, b: BoardRow) => number> = {
    activity: (a, b) => a.lastActivity.localeCompare(b.lastActivity),
    progress: (a, b) => ratio(a) - ratio(b) || b.total - a.total,
    cost: (a, b) => a.costUsd - b.costUsd,
    agents: (a, b) => a.agentsRunning.length - b.agentsRunning.length || a.agentsUsed.length - b.agentsUsed.length,
    name: (a, b) => a.name.localeCompare(b.name),
  };
  return [...rows].sort((a, b) => comparators[key](a, b) * dir);
}

export function groupRunsByEpic(records: RunRecord[]): Map<string, RunRecord[]> {
  const groups = new Map<string, RunRecord[]>();
  for (const r of [...records].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const key = r.epic ?? "(sem épico)";
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return groups;
}

export function renderBoard(records: RunRecord[], commits: string[], epics?: EpicProgress[]): string {
  const lines: string[] = [`${bold("ÉPICOS")} ${muted(`· ${new Date().toLocaleString("pt-BR")} ·`)} ${machineLine()}`, ``];
  if (epics) lines.push(renderEpics(epics), ``, muted(`RUNS LOCAIS POR ÉPICO`));
  if (!records.length) lines.push("Nenhum run registrado ainda. Despache com --epic <KEY> pra ligar um run a um épico.");
  for (const [epic, runs] of groupRunsByEpic(records)) {
    const agents = [...new Set(runs.map((r) => r.agent))].join(", ");
    const ok = runs.filter((r) => runOutcome(r) === "ok").length;
    const last = runs[runs.length - 1];
    lines.push(`${accent("▸")} ${bold(epic)} — ${runs.length} runs (${ok} ok) · agentes: ${agents} · ${resourcesLabel(runs)}`);
    lines.push(muted(`  último: ${last.startedAt} · ${last.agent} via ${last.provider} · ${last.task.slice(0, 70)}`));
  }
  if (commits.length) {
    lines.push(``, muted(`COMMITS RECENTES (repo atual)`));
    for (const c of commits) lines.push(`  ${dim(c)}`);
  }
  return lines.join("\n");
}

export function recentCommits(cwd: string, n = 5): Promise<string[]> {
  return new Promise((resolve) => {
    // Os commits são decorativos: qualquer falha do git (inclusive o
    // spawn LANÇANDO EIO síncrono no Windows sob carga) vira lista vazia.
    try {
      const child = spawn("git", ["log", `--oneline`, `-${n}`], { cwd, stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("error", () => resolve([]));
      child.on("close", () => resolve(out.trim() ? out.trim().split("\n") : []));
    } catch {
      resolve([]);
    }
  });
}
