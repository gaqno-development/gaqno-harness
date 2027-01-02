import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { AgentDef } from "./types.js";

/**
 * Agente declarativo: arquivo .md com frontmatter simples (chave: valor,
 * um por linha; `skills` é lista separada por vírgula) e o corpo como
 * prompt do papel. Parser próprio de propósito: o formato é nosso e
 * pequeno, lib de YAML seria dependência sem retorno.
 */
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
    readOnly: /^n[ãa]o$/i.test(meta.escreve ?? "") || undefined,
    prompt: match[2].trim(),
    file,
  };
}

export async function loadAgents(dir: string): Promise<AgentDef[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
  const agents: AgentDef[] = [];
  for (const f of files) {
    agents.push(parseAgentFile(await readFile(join(dir, f), "utf8"), join(dir, f)));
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

/** Skill declarativa: harness/skills/<nome>/SKILL.md; o texto entra no prompt do agente. */
export async function loadSkill(skillsDir: string, name: string): Promise<string> {
  try {
    return (await readFile(join(skillsDir, name, "SKILL.md"), "utf8")).trim();
  } catch {
    throw new Error(`Skill "${name}" não encontrada em ${join(skillsDir, name)}/SKILL.md.`);
  }
}
