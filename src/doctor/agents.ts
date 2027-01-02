import { existsSync } from "node:fs";
import { cp, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseAgentFile } from "../agents.js";
import { getProvider } from "../providers.js";
import type { AgentDef } from "../types.js";
import { mend, type Check, type DoctorContext, type Finding } from "./types.js";

async function readAgents(dir: string): Promise<{ agents: AgentDef[]; broken: Finding[] }> {
  const agents: AgentDef[] = [];
  const broken: Finding[] = [];
  for (const file of (await readdir(dir).catch(() => [])).filter((name) => name.endsWith(".md")).sort()) {
    const path = join(dir, file);
    try {
      agents.push(parseAgentFile(await readFile(path, "utf8"), path));
    } catch (err) {
      broken.push({ state: "problem", title: `${path}: ${(err as Error).message}`, next: "corrija o cabeçalho do arquivo; enquanto isso, nenhum agente carrega" });
    }
  }
  return { agents, broken };
}

async function missingSkills(agents: AgentDef[], context: DoctorContext): Promise<Finding[]> {
  const names = [...new Set(agents.flatMap(({ skills }) => skills))].filter((name) => !existsSync(join(context.harnessDir, "skills", name, "SKILL.md")));
  return Promise.all(
    names.map(async (name): Promise<Finding> => {
      const packaged = join(context.packagedDir, "skills", name);
      const users = agents.filter(({ skills }) => skills.includes(name)).map((agent) => agent.name).join(", ");
      const title = `falta a skill ${name}, usada por ${users}`;
      if (!existsSync(join(packaged, "SKILL.md"))) return { state: "problem", title, next: `crie ${join(context.harnessDir, "skills", name, "SKILL.md")} ou tire a skill do agente` };
      return mend(context, `repus a skill ${name}, usada por ${users}`, title, () => cp(packaged, join(context.harnessDir, "skills", name), { recursive: true }));
    }),
  );
}

async function providerProblem(agent: AgentDef): Promise<Finding[]> {
  try {
    const { ok, detail } = await getProvider(agent.provider).available();
    return ok ? [] : [{ state: "problem", title: `${agent.name} usa ${agent.provider}, que não está pronto: ${detail}`, next: "conecte em /connect, ou troque o provedor com p na aba Agentes" }];
  } catch (err) {
    return [{ state: "problem", title: `${agent.name}: ${(err as Error).message}`, next: "troque o provedor com p na aba Agentes" }];
  }
}

export const agentsCanWork: Check = async (context) => {
  const { agents, broken } = await readAgents(join(context.harnessDir, "agents"));
  if (!agents.length && !broken.length) return [{ state: "problem", title: `nenhum agente em ${join(context.harnessDir, "agents")}`, next: "rode: gaqno-harness preset install exemplos" }];
  const [skills, providers] = await Promise.all([missingSkills(agents, context), Promise.all(agents.map(providerProblem))]);
  return [...broken, ...skills, ...providers.flat()];
};
