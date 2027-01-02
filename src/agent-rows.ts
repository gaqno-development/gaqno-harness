import { COORDINATOR } from "./coordinator.js";
import { isEffort, type ModelChoice } from "./model-choice.js";
import { outOfQuota } from "./retry.js";
import { runOutcome, type AgentDef, type RunRecord } from "./types.js";

export interface AgentRow {
  name: string;
  provider: string;
  choice: ModelChoice;
  about: string;
  readOnly?: boolean;
  skills: string[];
  mcp: string[];
  file: string;
  working: RunRecord[];
  awaiting: string[];
  done: number;
  failed: number;
  costUsd: number;
}

const aboutOf = (prompt: string): string => prompt.split(/\n\s*\n/)[0].replace(/\s+/g, " ").replace(/^Você é (o |a |um |uma )?/i, "").replace(/^./, (c) => c.toUpperCase());

function awaitedEpics(own: RunRecord[], live: RunRecord[]): string[] {
  const led = new Set(own.map((r) => r.epic));
  const deciding = new Set(live.filter((r) => r.agent === COORDINATOR).map((r) => r.epic));
  return [...new Set(live.flatMap((r) => (r.epic && r.agent !== COORDINATOR && led.has(r.epic) && !deciding.has(r.epic) ? r.epic : [])))];
}

export function agentRows(agents: AgentDef[], records: RunRecord[]): AgentRow[] {
  const live = records.filter((r) => r.status === "running" && !r.orphan);
  const handedOff = new Set(records.map((r) => r.continues));
  return agents.map(({ name, provider, model, effort, skills, mcp = [], readOnly, prompt, file }) => {
    const own = records.filter((r) => r.agent === name);
    const count = (outcome: string) => own.filter((r) => runOutcome(r) === outcome).length;
    return {
      name, provider, skills, mcp, readOnly, file, about: aboutOf(prompt),
      choice: { model, effort: effort && isEffort(effort) ? effort : undefined },
      working: live.filter((r) => r.agent === name).sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
      awaiting: name === COORDINATOR ? awaitedEpics(own, live) : [],
      done: count("ok"),
      failed: own.filter((r) => runOutcome(r) === "failed" && !(outOfQuota(r) && handedOff.has(r.id))).length,
      costUsd: own.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
    };
  });
}
