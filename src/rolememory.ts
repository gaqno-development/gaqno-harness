import { maskSecrets } from "./secrets.js";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * A memória de um papel. Cada épico tem a própria instância do agente,
 * com conversa separada; o que uma aprende fica num arquivo do papel e
 * todas leem. Um acréscimo por linha: várias instâncias gravam juntas.
 */
export interface Lesson {
  at: number;
  /** De onde veio: o card ou épico da instância que aprendeu. */
  from: string;
  text: string;
}

/** Quantas lições entram no prompt: as mais novas. O arquivo guarda todas. */
const IN_PROMPT = 40;
const MARK = /\[\[memoria:\s*([^\]]+)\]\]/g;
const LINE = /^- (\S+) \[([^\]]*)\] (.+)$/;

export const memoryPath = (runsDir: string, agent: string): string => join(runsDir, "..", "memoria", `${agent}.md`);
export const parseLessons = (text: string): string[] => [...text.matchAll(MARK)].map((m) => m[1].replace(/\s+/g, " ").trim().slice(0, 400)).filter(Boolean);
export const stripLessons = (text: string): string => (text.includes("[[memoria:") ? text.replace(MARK, "").trim() : text);

export async function loadLessons(runsDir: string, agent: string): Promise<Lesson[]> {
  const text = await readFile(memoryPath(runsDir, agent), "utf8").catch(() => "");
  const byText = new Map<string, Lesson>();
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (m && !byText.has(m[3])) byText.set(m[3], { at: Date.parse(m[1]) || 0, from: m[2], text: m[3] });
  }
  return [...byText.values()];
}

export async function saveLessons(runsDir: string, agent: string, from: string, lessons: string[], now = new Date()): Promise<void> {
  const known = new Set((await loadLessons(runsDir, agent)).map((l) => l.text));
  const fresh = [...new Set(lessons)].filter((l) => !known.has(l));
  if (!fresh.length) return;
  await mkdir(join(runsDir, "..", "memoria"), { recursive: true });
  await appendFile(memoryPath(runsDir, agent), maskSecrets(fresh.map((l) => `- ${now.toISOString()} [${from.replace(/[\][\s]/g, "")}] ${l}\n`).join("")));
}

const list = (lessons: Lesson[]) => lessons.slice(-IN_PROMPT).map((l) => `- (${l.from || "geral"}, ${new Date(l.at).toISOString().slice(0, 10)}) ${l.text}`).join("\n");

/** O que uma instância nova recebe: o que as outras já aprenderam e como contribuir. */
export function memoryBlock(lessons: Lesson[]): string {
  return [
    `=== MEMÓRIA DO SEU PAPEL ===`,
    `Há uma instância sua por épico, cada uma com a própria conversa, e todas dividem esta memória. Ela é registro, não ordem: confira no código antes de se apoiar nela.`,
    lessons.length ? list(lessons) : "Vazia ainda.",
    `Aprendeu algo que serve a outro épico (armadilha do repositório, como rodar os testes, decisão que vale para todos)? Emita ao final [[memoria: <uma frase>]]. Não registre andamento, o que já está acima, nem credencial ou dado pessoal. Se uma linha acima estiver errada, registre a correção.`,
  ].join("\n");
}

/** O que uma instância que já estava conversando ainda não viu. */
export function memoryNews(lessons: Lesson[], since: number, own: string[]): string {
  const fresh = lessons.filter((l) => l.at > since && !own.includes(l.from));
  return fresh.length ? `\n\n[memória do seu papel: o que outras instâncias suas registraram desde a sua última rodada]\n${list(fresh)}` : "";
}
