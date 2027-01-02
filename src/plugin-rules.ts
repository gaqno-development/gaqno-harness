import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const MAX_DESCRIPTION = 160;
const INTRO = `REGRAS E SKILLS DISPONÍVEIS. Cada uma é um arquivo. Antes de começar, leia as que o trabalho pede e siga as regras delas. Quando um texto citar uma skill ou um agente de plugin, é um destes:`;

interface Rule {
  file: string;
  description: string;
}

const list = async (dir: string): Promise<string[]> => (await readdir(dir).catch((): string[] => [])).sort();

function describe(text: string): string {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const description = /^description:[ \t]*(?:[>|][-+]?\s*\n\s*)?["']?(.+?)["']?\s*$/m.exec(head)?.[1] ?? "";
  return description.length > MAX_DESCRIPTION ? `${description.slice(0, MAX_DESCRIPTION).trimEnd()}…` : description;
}

async function readRule(file: string): Promise<Rule[]> {
  const text = await readFile(file, "utf8").catch(() => undefined);
  return text === undefined ? [] : [{ file, description: describe(text) }];
}

async function rulesIn(dir: string): Promise<Rule[]> {
  const [skills, agents] = await Promise.all([list(join(dir, "skills")), list(join(dir, "agents"))]);
  const files = [...skills.map((name) => join(dir, "skills", name, "SKILL.md")), ...agents.filter((name) => name.endsWith(".md")).map((name) => join(dir, "agents", name))];
  return (await Promise.all(files.map(readRule))).flat();
}

export async function pluginRules(pluginDirs: string[]): Promise<string> {
  const rules = (await Promise.all(pluginDirs.map(rulesIn))).flat();
  return rules.length ? [INTRO, ...rules.map(({ file, description }) => `- ${file}${description ? `: ${description}` : ""}`)].join("\n") : "";
}
