import { COORDINATOR } from "./coordinator.js";
import { runOutcome, type RunRecord } from "./types.js";

/** Uma etapa do fluxo do time, com os agentes dela na ordem em que são chamados (`fluxo.json` no diretório do harness). */
export interface FlowStage {
  etapa: string;
  agentes: string[];
}

/** `redo`: entregou, mas uma etapa anterior rodou depois, então precisa passar de novo. */
export type NodeState = "idle" | "running" | "ok" | "failed" | "cancelled" | "redo";

export interface FlowNode {
  agent: string;
  stage?: string;
  state: NodeState;
  runs: number;
  /** Quantos deste agente trabalham agora. */
  working: number;
  last?: RunRecord;
}

/** Lê o `fluxo.json`; formato errado lança com o motivo, para não virar um diagrama vazio. */
export function parseFlow(text: string): FlowStage[] {
  const value: unknown = JSON.parse(text);
  const valid = Array.isArray(value) && value.every((s) => typeof s?.etapa === "string" && Array.isArray(s.agentes) && s.agentes.every((a: unknown) => typeof a === "string"));
  if (!valid) throw new Error('fluxo.json: esperado [{ "etapa": "Engenharia", "agentes": ["dev", "revisor"] }]');
  return value as FlowStage[];
}

/** Os agentes do fluxo e em que pé cada um está nestes runs. Sem fluxo configurado, vale a ordem em que apareceram. */
export function flowNodes(runs: RunRecord[], stages: FlowStage[] = []): FlowNode[] {
  const sorted = [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const order = new Map<string, string | undefined>();
  for (const { etapa, agentes } of stages) for (const agent of agentes) if (!order.has(agent)) order.set(agent, etapa);
  for (const { agent } of sorted) if (!order.has(agent)) order.set(agent, undefined);
  let newest = ""; // o início mais recente entre as etapas anteriores
  return [...order].map(([agent, stage]) => {
    const own = sorted.filter((r) => r.agent === agent);
    const last = own.at(-1);
    const working = own.filter((r) => r.status === "running" && !r.orphan).length;
    let state: NodeState = "idle";
    if (working) state = "running";
    else if (last) {
      const outcome = last.orphan ? "failed" : runOutcome(last);
      state = outcome === "ok" && newest > last.startedAt ? "redo" : outcome === "running" ? "failed" : outcome;
    }
    if (last && last.startedAt > newest && agent !== COORDINATOR) newest = last.startedAt;
    return { agent, stage, state, runs: own.length, working, last };
  });
}
