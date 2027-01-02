import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { configDir } from "./org.js";
import { join } from "node:path";

export interface JiraBoard {
  projeto: string;
  nome?: string;
  tipo?: "epicos" | "cards";
  jql?: string;
}

export interface BoardStatus {
  projeto: string;
  nome: string;
  jql?: string;
  error?: string;
}

export function parseBoards(text: string): JiraBoard[] {
  if (!text.trim()) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("boards.json não é um JSON válido");
  }
  if (!Array.isArray(raw)) throw new Error('boards.json espera uma lista: [{ "projeto": "ABC" }]');
  const seen = new Set<string>();
  return raw.map((item: JiraBoard) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(item?.projeto ?? "")) throw new Error(`boards.json: "projeto" inválido (${JSON.stringify(item?.projeto)}); use a chave do Jira, como ABC`);
    if (item.tipo && item.tipo !== "epicos" && item.tipo !== "cards") throw new Error(`boards.json: "tipo" de ${item.projeto} deve ser "epicos" ou "cards"`);
    if (seen.has(item.projeto)) throw new Error(`boards.json: ${item.projeto} aparece duas vezes`);
    seen.add(item.projeto);
    return item;
  });
}

export function boardJql(board: JiraBoard): string {
  const mine =
    board.jql ??
    (board.tipo === "cards"
      ? "issuetype not in subTaskIssueTypes() AND statusCategory != Done AND assignee = currentUser()"
      : 'issuetype = Epic AND statusCategory = "In Progress" AND assignee = currentUser()');
  return `project = "${board.projeto}" AND (${mine}) ORDER BY updated DESC`;
}

export const boardOf = (key: string): string => key.slice(0, Math.max(0, key.lastIndexOf("-")));

export const userBoardsPath = (env: NodeJS.ProcessEnv = process.env): string =>
  join(configDir(env), "boards.json");

export async function readBoardsFile(paths: string[]): Promise<{ text: string; path: string }> {
  const path = paths.find((candidate) => existsSync(candidate)) ?? paths[paths.length - 1];
  return { text: await readFile(path, "utf8").catch(() => ""), path };
}
