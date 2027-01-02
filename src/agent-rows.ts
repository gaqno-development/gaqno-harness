import { COORDINATOR } from "./coordinator.js";
import { isEffort, type ModelChoice } from "./model-choice.js";
import { runOutcome, type AgentDef, type RunRecord } from "./types.js";

/** Um agente na aba Agentes: quem é, onde está agora e o que já gastou. */
export interface AgentRow {
  name: string;
  provider: string;
  choice: ModelChoice;
  skills: string[];
  file: string;
  /** Uma linha por instância ocupada; vazio = livre. */
  busy: string[];
  done: number;
  failed: number;
  costUsd: number;
}

const placeOf = (run: RunRecord): string => run.card ?? run.epic ?? "trabalho sem épico";

/** O coordenador só ocupa a vez quando decide; no resto do tempo ele aguarda o time do épico. */
function awaitedEpics(own: RunRecord[], live: RunRecord[]): string[] {
  const led = new Set(own.map((r) => r.epic));
  const deciding = new Set(live.filter((r) => r.agent === COORDINATOR).map((r) => r.epic));
  return [...new Set(live.flatMap((r) => (r.epic && r.agent !== COORDINATOR && led.has(r.epic) && !deciding.has(r.epic) ? r.epic : [])))];
}

export function agentRows(agents: AgentDef[], records: RunRecord[]): AgentRow[] {
  const live = records.filter((r) => r.status === "running" && !r.orphan);
  return agents.map(({ name, provider, model, effort, skills, file }) => {
    const own = records.filter((r) => r.agent === name);
    const count = (outcome: string) => own.filter((r) => runOutcome(r) === outcome).length;
    return {
      name, provider, skills, file,
      choice: { model, effort: effort && isEffort(effort) ? effort : undefined },
      busy: [...live.filter((r) => r.agent === name).map((r) => `trabalhando no ${placeOf(r)}`), ...(name === COORDINATOR ? awaitedEpics(own, live).map((e) => `aguardando o time do ${e}`) : [])],
      done: count("ok"),
      failed: count("failed"),
      costUsd: own.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
    };
  });
}
