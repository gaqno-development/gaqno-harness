import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { grantedTools, withGranted } from "./agent-tools.js";
import type { AgentDef, Reach } from "./types.js";

const isYes = (value = ""): boolean => /^sim$/i.test(value);
const isNo = (value = ""): boolean => /^n[ãa]o$/i.test(value);

const listOf = (value = ""): string[] => value.split(",").map((item) => item.trim()).filter(Boolean);

function reachOf({ rede, pastas }: Record<string, string>): Reach | undefined {
  const folders = listOf(pastas).map((folder) => folder.replace(/^~(?=\/)/, homedir()));
  return isYes(rede) || folders.length ? { network: isYes(rede), folders } : undefined;
}

export function parseAgentFile(content: string, file: string): AgentDef {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(content);
  if (!match) throw new Error(`${file}: frontmatter ausente (esperado bloco --- no topo).`);
  const meta: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  if (!meta.name) throw new Error(`${file}: frontmatter sem "name".`);
  if (!meta.provider) throw new Error(`${file}: frontmatter sem "provider".`);
  return {
    name: meta.name,
    provider: meta.provider,
    model: meta.model || undefined,
    effort: meta.effort || undefined,
    skills: meta.skills ? meta.skills.split(",").map((s) => s.trim()).filter(Boolean) : [],
    plugins: meta.plugins ? meta.plugins.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
    mcp: meta.mcp ? meta.mcp.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
    readOnly: isNo(meta.escreve) || undefined,
    toolless: isNo(meta.ferramentas) || undefined,
    reach: reachOf(meta),
    prompt: match[2].trim(),
    file,
  };
}

export async function loadAgents(dir: string): Promise<AgentDef[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
  const granted = await grantedTools();
  const agents: AgentDef[] = [];
  for (const f of files) {
    const agent = parseAgentFile(await readFile(join(dir, f), "utf8"), join(dir, f));
    agents.push({ ...agent, mcp: withGranted(agent.mcp, granted[agent.name]) });
  }
  return agents;
}

export async function loadAgent(dir: string, name: string): Promise<AgentDef> {
  const agents = await loadAgents(dir);
  const agent = agents.find((a) => a.name === name);
  if (!agent) {
    throw new Error(`Agente "${name}" não encontrado em ${dir}. Disponíveis: ${agents.map((a) => a.name).join(", ") || "nenhum"}.`);
  }
  return agent;
}

export async function loadSkill(skillsDir: string, name: string): Promise<string> {
  try {
    return (await readFile(join(skillsDir, name, "SKILL.md"), "utf8")).trim();
  } catch {
    throw new Error(`Skill "${name}" não encontrada em ${join(skillsDir, name)}/SKILL.md.`);
  }
}
