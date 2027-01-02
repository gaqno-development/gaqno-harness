import { COORDINATOR } from "./coordinator.js";
import { isEffort, type ModelChoice } from "./model-choice.js";
import { runOutcome, type AgentDef, type RunRecord } from "./types.js";

/** Um agente na aba Agentes: quem é, onde está agora e o que já gastou. */
export interface AgentRow {
  name: string;
  provider: string;
  choice: ModelChoice;
  /** O papel dele, nas palavras do próprio arquivo. */
  about: string;
  /** Só lê, não altera arquivos. */
  readOnly?: boolean;
  skills: string[];
  /** Servidores MCP que ele pode usar. */
  mcp: string[];
  file: string;
  /** O que ele está fazendo agora, do mais antigo ao mais novo. */
  working: RunRecord[];
  /** Os épicos que ele conduz e cujo time ainda trabalha. */
  awaiting: string[];
  done: number;
  failed: number;
  costUsd: number;
}

/** O primeiro parágrafo das instruções, sem a abertura que todos repetem. */
const aboutOf = (prompt: string): string => prompt.split(/\n\s*\n/)[0].replace(/\s+/g, " ").replace(/^Você é (o |a |um |uma )?/i, "").replace(/^./, (c) => c.toUpperCase());

/** O coordenador só ocupa a vez quando decide; no resto do tempo ele aguarda o time do épico. */
function awaitedEpics(own: RunRecord[], live: RunRecord[]): string[] {
  const led = new Set(own.map((r) => r.epic));
  const deciding = new Set(live.filter((r) => r.agent === COORDINATOR).map((r) => r.epic));
  return [...new Set(live.flatMap((r) => (r.epic && r.agent !== COORDINATOR && led.has(r.epic) && !deciding.has(r.epic) ? r.epic : [])))];
}

export function agentRows(agents: AgentDef[], records: RunRecord[]): AgentRow[] {
  const live = records.filter((r) => r.status === "running" && !r.orphan);
  return agents.map(({ name, provider, model, effort, skills, mcp = [], readOnly, prompt, file }) => {
    const own = records.filter((r) => r.agent === name);
    const count = (outcome: string) => own.filter((r) => runOutcome(r) === outcome).length;
    return {
      name, provider, skills, mcp, readOnly, file, about: aboutOf(prompt),
      choice: { model, effort: effort && isEffort(effort) ? effort : undefined },
      working: live.filter((r) => r.agent === name).sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
      awaiting: name === COORDINATOR ? awaitedEpics(own, live) : [],
      done: count("ok"),
      failed: count("failed"),
      costUsd: own.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
    };
  });
}
