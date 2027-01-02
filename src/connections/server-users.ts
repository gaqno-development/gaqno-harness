import { join } from "node:path";
import { grantedTools, grantServer, serverOf } from "../agent-tools.js";
import { loadAgents } from "../agents.js";
import { isReadOnly, type McpStatus } from "../mcp.js";
import type { Terminal } from "./types.js";

const ALL = /^todos$/i;
const NOBODY = /^nenhum$/i;

export interface ServerUsers {
  using: string[];
  available: string[];
  granted: boolean;
}

export async function usersOf(harnessDir: string, server: string): Promise<ServerUsers> {
  const [agents, granted] = await Promise.all([loadAgents(join(harnessDir, "agents")).catch(() => []), grantedTools()]);
  const able = agents.filter(({ toolless }) => !toolless);
  return {
    using: able.filter(({ mcp }) => mcp?.some((entry) => serverOf(entry) === server)).map(({ name }) => name),
    available: able.map(({ name }) => name),
    granted: Object.values(granted).flat().some((entry) => serverOf(entry) === server),
  };
}

export function pickAgents(answer: string, available: string[]): string[] {
  if (ALL.test(answer)) return available;
  if (NOBODY.test(answer)) return [];
  return answer.split(/[\s,]+/).filter(Boolean).map((word) => {
    const agent = /^\d+$/.test(word) ? available[Number(word) - 1] : available.find((name) => name === word);
    if (!agent) throw new Error(`não há agente "${word}"`);
    return agent;
  });
}

export async function askUsers(terminal: Terminal, harnessDir: string, server: string, { tools }: McpStatus): Promise<void> {
  const { using, available } = await usersOf(harnessDir, server);
  if (!available.length) return;
  available.forEach((name, i) => terminal.say(`  ${i + 1}. ${name}${using.includes(name) ? " · já usa" : ""}`));
  const answer = await terminal.ask(`Quem pode usar o ${server} (números ou nomes, "todos" ou "nenhum", Enter deixa como está): `);
  if (!answer) return;
  const agents = pickAgents(answer, available);
  const reading = tools.filter(isReadOnly).length;
  const everything = agents.length > 0 && reading < tools.length && (await terminal.confirm(`Das ${tools.length} ferramentas, ${reading} se declaram só de leitura. ${reading ? "" : "Sem as outras, o agente fica sem nenhuma. "}Liberar também as outras, que podem alterar dados`));
  await grantServer(server, agents, everything);
  terminal.say(agents.length ? `✓ ${agents.join(", ")} já podem usar o ${server}` : `✓ ${server} desligado dos agentes`);
}
