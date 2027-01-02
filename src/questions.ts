import { maskSecrets } from "./secrets.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface Question {
  id: string;
  text: string;
  key?: string;
  ts: string;
}

const ASK = /\[\[pergunta:\s*([^\]|]+)(?:\|\s*([^\]]*))?\]\]/g;
const SOLVED = /\[\[resolvida:\s*([\w-]+)\s*\]\]/g;

export interface QuestionActions {
  asked: { text: string; key?: string }[];
  solved: string[];
}

export function parseQuestions(reply: string): QuestionActions {
  return {
    asked: [...reply.matchAll(ASK)].map((m) => ({ text: m[1].trim(), key: m[2]?.trim() || undefined })),
    solved: [...reply.matchAll(SOLVED)].map((m) => m[1]),
  };
}

export const stripQuestions = (reply: string): string => reply.replace(ASK, "").replace(SOLVED, "").trim();

export async function loadQuestions(path: string): Promise<Question[]> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    return Array.isArray(value) ? value.filter((q) => typeof q?.id === "string" && typeof q.text === "string" && typeof q.ts === "string") : [];
  } catch {
    return [];
  }
}

export async function updateQuestions(path: string, change: Partial<QuestionActions>, now = new Date()): Promise<Question[]> {
  const open = (await loadQuestions(path)).filter((q) => !change.solved?.includes(q.id));
  for (const { text, key } of change.asked ?? []) {
    if (open.some((q) => q.text === text)) continue;
    let n = open.length + 1;
    const stamp = now.getTime().toString(36);
    while (open.some((q) => q.id === `${stamp}-${n}`)) n++;
    open.push({ id: `${stamp}-${n}`, text, key, ts: now.toISOString() });
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, maskSecrets(JSON.stringify(open, null, 2)));
  return open;
}

export const questionsContext = (open: Question[]): string =>
  open.length ? `\n\nPERGUNTAS SUAS AINDA ABERTAS (se a conversa já respondeu, emita [[resolvida: <id>]]):\n${open.map((q) => `- ${q.id}: ${q.text}`).join("\n")}` : "";
