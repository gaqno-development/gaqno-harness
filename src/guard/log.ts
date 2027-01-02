import { appendFileSync, mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { configDir } from "../org.js";
import { maskSecrets } from "../secrets.js";

export type GuardAction = "blocked" | "allowed" | "denied" | "asked";

export interface GuardEntry {
  at: string;
  agent: string;
  action: GuardAction;
  request: string;
  reason: string;
}

const MAX_REQUEST = 200;
const LABEL: Record<GuardAction, string> = { blocked: "✗ bloqueado", denied: "✗ negado", allowed: "✓ liberado", asked: "? com você" };

export const guardLogPath = (): string => join(configDir(), "protecao.jsonl");

export function requestText(toolName: string, input: Record<string, unknown>): string {
  const what = input.command ?? input.file_path ?? input.path ?? input.url ?? JSON.stringify(input);
  return `${toolName}: ${String(what).replace(/\s+/g, " ")}`;
}

export function logGuard(entry: Omit<GuardEntry, "at">, path = guardLogPath()): void {
  mkdirSync(dirname(path), { recursive: true });
  const line = { at: new Date().toISOString(), ...entry, request: entry.request.slice(0, MAX_REQUEST) };
  appendFileSync(path, `${maskSecrets(JSON.stringify(line))}\n`, { mode: 0o600 });
}

const parseEntry = (line: string): GuardEntry[] => {
  try {
    return [JSON.parse(line) as GuardEntry];
  } catch {
    return [];
  }
};

export async function readGuardLog(limit: number, path = guardLogPath()): Promise<GuardEntry[]> {
  const text = await readFile(path, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).slice(-limit).flatMap(parseEntry).reverse();
}

export function renderGuardLog(entries: GuardEntry[], agent: string | undefined): string {
  const head = agent ? `Regras fixas ligadas · guardião: ${agent}` : "Regras fixas ligadas · guardião desligado (crie guardiao.json para ligar)";
  const lines = entries.map(({ at, agent: who, action, request, reason }) => `${new Date(at).toLocaleString("pt-BR")}  ${LABEL[action].padEnd(12)} ${who.padEnd(14)} ${request} · ${reason}`);
  return [head, "", ...(lines.length ? lines : ["Nenhuma decisão registrada ainda."])].join("\n");
}
