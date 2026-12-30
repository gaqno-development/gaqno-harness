import { spawn } from "node:child_process";
import { renderEpics, type EpicProgress } from "./epics.js";
import { machineLine, resourcesLabel } from "./sysinfo.js";
import { accent, bold, dim, muted } from "./theme.js";
import type { RunRecord } from "./types.js";

/**
 * A segunda visão do CLI: o quadro de épicos. Sem daemon e sem banco:
 * o quadro é uma projeção dos run records (.harness/runs/) agrupados
 * por épico, mais os commits recentes do repo atual. `--watch` só
 * redesenha a projeção a cada poucos segundos.
 */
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
    const ok = runs.filter((r) => r.exitCode === 0).length;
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
    const child = spawn("git", ["log", `--oneline`, `-${n}`], { cwd, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", () => resolve([]));
    child.on("close", () => resolve(out.trim() ? out.trim().split("\n") : []));
  });
}
