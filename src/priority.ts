import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { writeRecord } from "./record-file.js";

/** Importância de cada épico, dada pela pessoa: 0 é o normal e não fica gravado. */
export type Priorities = Record<string, number>;
export const MAX_PRIORITY = 2;

export async function loadPriorities(path: string): Promise<Priorities> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as Priorities;
    return Object.fromEntries(Object.entries(value ?? {}).filter(([, n]) => Number.isInteger(n) && n !== 0 && Math.abs(n) <= MAX_PRIORITY));
  } catch {
    return {};
  }
}

export async function setPriority(path: string, epic: string, level: number): Promise<Priorities> {
  const next = await loadPriorities(path);
  delete next[epic];
  if (level) next[epic] = Math.max(-MAX_PRIORITY, Math.min(MAX_PRIORITY, level));
  await mkdir(dirname(path), { recursive: true });
  await writeRecord(path, next);
  return next;
}

export const PRIORITY_NAME: Record<number, string> = { 2: "urgente", 1: "alta", 0: "normal", [-1]: "baixa", [-2]: "mínima" };
export const priorityMark = (n = 0): string => (n > 0 ? "▲" : "▼").repeat(Math.abs(n));

export function priorityContext(priorities: Priorities): string {
  const list = Object.entries(priorities).sort(([, a], [, b]) => b - a);
  return list.length ? `\n\nPRIORIDADE DADA PELO USUÁRIO (as vagas já seguem esta ordem; os outros épicos são normais): ${list.map(([epic, n]) => `${epic} ${PRIORITY_NAME[n]}`).join(", ")}.` : "";
}
