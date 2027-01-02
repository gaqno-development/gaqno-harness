import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { writeRecord } from "./record-file.js";

/** Os épicos que a pessoa tirou da lista. Só a tela muda: o tracker e os runs ficam como estão. */
export async function loadHidden(path: string): Promise<string[]> {
  const text = await readFile(path, "utf8").catch(() => "[]");
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

export async function setHidden(path: string, key: string, hidden: boolean): Promise<string[]> {
  const next = (await loadHidden(path)).filter((k) => k !== key);
  if (hidden) next.push(key);
  await mkdir(dirname(path), { recursive: true });
  await writeRecord(path, next);
  return next;
}

const MAX_DISMISSED = 500;

/** Falhas já vistas saem da aba Atenção. Ficam só as últimas: a tela esquece falha de mais de um dia. */
export async function dismiss(path: string, ids: string[]): Promise<string[]> {
  const next = [...new Set([...(await loadHidden(path)), ...ids])].slice(-MAX_DISMISSED);
  await mkdir(dirname(path), { recursive: true });
  await writeRecord(path, next);
  return next;
}

/** O que o Maestro precisa saber: épico fora da lista não se cobra por iniciativa própria. */
export const hiddenContext = (hidden: string[]): string =>
  hidden.length ? `\n\nÉPICOS QUE O USUÁRIO TIROU DA LISTA (não cobre, não sugira nem despache para eles sem ele pedir): ${hidden.join(", ")}` : "";
