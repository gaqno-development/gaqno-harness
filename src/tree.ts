import type { HarnessRun } from "./contract.js";
import type { TrackerIssue } from "./tracker.js";
import { COORDINATOR } from "./coordinator.js";
import type { RunRecord } from "./types.js";

/**
 * A árvore do épico: cada filha com os agentes (runs) que trabalharam
 * nela embaixo. Um run pertence a uma filha quando foi despachado
 * direto nela (epic = chave da filha) ou quando a tarefa cita a chave
 * da filha. O que não casa com filha nenhuma fica no épico.
 */
export interface ChildNode {
  issue: TrackerIssue;
  runs: RunRecord[];
  v2runs: HarnessRun[];
}

export interface EpicTree {
  children: ChildNode[];
  unassigned: RunRecord[];
  unassignedV2: HarnessRun[];
}

export function epicTree(children: TrackerIssue[], records: RunRecord[], v2runs: HarnessRun[], epicKey: string): EpicTree {
  const nodes = new Map<string, ChildNode>(children.map((issue) => [issue.key, { issue, runs: [], v2runs: [] }]));
  const unassigned: RunRecord[] = [];
  for (const record of records) {
    if (record.agent === COORDINATOR) {
      unassigned.push(record);
      continue;
    }
    // O card declarado no despacho manda; sem ele, vale a filha citada primeiro na tarefa.
    const mentioned = () => record.task.match(/[A-Z][A-Z0-9]*-\d+/g)?.find((key) => nodes.has(key));
    const node = nodes.get(record.card ?? "") ?? nodes.get(record.epic ?? "") ?? nodes.get(mentioned() ?? "");
    if (node) node.runs.push(record);
    else if (record.epic === epicKey || record.epic === undefined) unassigned.push(record);
  }
  const unassignedV2: HarnessRun[] = [];
  for (const run of v2runs) {
    const node = nodes.get(run.itemKey);
    if (node) node.v2runs.push(run);
    else unassignedV2.push(run);
  }
  return { children: [...nodes.values()], unassigned, unassignedV2 };
}

/** A última mensagem do agente: a última linha não vazia da saída dele, truncada. */
export function lastMessage(output: string, max = 80): string {
  const lines = output.split("\n").map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1] ?? "";
  return last.length > max ? `${last.slice(0, max)}…` : last;
}
