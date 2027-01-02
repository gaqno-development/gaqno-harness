import { processStart } from "./children.js";
import { COORDINATOR } from "./coordinator.js";
import { outOfQuota } from "./retry.js";
import { cancelRunById, ownerState } from "./run.js";
import { buildChains } from "./tui/session-model.js";
import type { RunRecord } from "./types.js";

export const MAX_AGE_MS = 24 * 60 * 60_000;

export interface Interrupted {
  root: string;
  last: RunRecord;
}

const endOf = (r: RunRecord): string => r.updatedAt ?? r.startedAt;

const claimed = (r: RunRecord): boolean => Boolean(r.resumer && r.resumer.pid !== process.pid && processStart(r.resumer.pid) === r.resumer.start);

const wasInterrupted = (r: RunRecord): boolean => Boolean(r.interrupted) || ((r.status === "running" || Boolean(r.retry) || outOfQuota(r)) && ownerState(r) === "dead");

export function interruptedRuns(records: RunRecord[], now: number): Interrupted[] {
  return buildChains(records).flatMap(({ id, runs }) => {
    const last = runs.at(-1)!;
    if (!last.epic || (last.mode !== "dispatch" && last.agent !== COORDINATOR)) return [];
    if (!wasInterrupted(last) || claimed(last) || now - Date.parse(endOf(last)) > MAX_AGE_MS) return [];
    const target = last.card ?? last.epic;
    if (records.some((r) => r.agent === last.agent && (r.card ?? r.epic) === target && r.startedAt > endOf(last))) return [];
    return [{ root: id, last }];
  });
}

export async function closeOrphans(runsDir: string, records: RunRecord[], resumed: Interrupted[]): Promise<number> {
  const back = new Set(resumed.map((i) => i.last.id));
  const left = records.filter((r) => r.status === "running" && !back.has(r.id) && ownerState(r) === "dead");
  const results = await Promise.all(left.map((r) => cancelRunById(runsDir, r.id).catch(() => "not-found")));
  return results.filter((r) => r === "orphan-cleaned").length;
}

export const coordinatorRoot = (records: RunRecord[], epic: string): string | undefined =>
  buildChains(records.filter((r) => r.agent === COORDINATOR && r.epic === epic)).sort((a, b) => a.runs.at(-1)!.startedAt.localeCompare(b.runs.at(-1)!.startedAt)).at(-1)?.id;

export function reopenMessage(team: string[] = []): string {
  return [
    "[aviso automático do harness, não é o usuário] O seu trabalho parou no meio, porque o harness fechou ou o limite de uso acabou, e volta agora. Confira o que já foi feito e continue de onde parou, sem recomeçar.",
    ...(team.length ? [`Já voltaram sozinhos, não despache de novo: ${team.join("; ")}.`] : []),
  ].join("\n");
}
