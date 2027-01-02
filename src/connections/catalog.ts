import { activeEpicSource } from "../epic-source.js";
import { getProvider } from "../providers.js";
import { boardConnection } from "./board.js";
import { CLI_AGENTS, cliAgentConnection } from "./cli-agents.js";
import { institutionConnection } from "./institution.js";
import { memoryConnection } from "./memory.js";
import { ollamaConnection, openRouterConnection } from "./models.js";
import { currentOrg } from "../org.js";
import { pullsConnection } from "./pulls.js";
import { isUsable, type Connection, type ConnectionGroup, type Health } from "./types.js";

export const CONNECTIONS: Connection[] = [...CLI_AGENTS.map(cliAgentConnection), openRouterConnection, ollamaConnection, boardConnection, pullsConnection, institutionConnection, ...(currentOrg() ? [] : [memoryConnection])];

export interface CheckedConnection {
  connection: Pick<Connection, "id" | "label" | "group">;
  health?: Health;
}

export const checkAll = (connections = CONNECTIONS): Promise<CheckedConnection[]> =>
  Promise.all(connections.map(async (connection) => ({ connection, health: await connection.check() })));

export function missingEssentials(checked: CheckedConnection[]): string[] {
  const has = (...groups: ConnectionGroup[]) => checked.some((c) => groups.includes(c.connection.group) && isUsable(c.health));
  return [...(has("agent", "model") ? [] : ["uma IA"]), ...(has("board") ? [] : ["o quadro"])];
}

export async function readyLocally(): Promise<boolean> {
  if (!(await activeEpicSource())) return false;
  return (await providersOnPath()).length > 0;
}

export async function providersOnPath(): Promise<string[]> {
  const checked = await Promise.all(CLI_AGENTS.map(async ({ id }) => ((await getProvider(id).available()).ok ? [id] : [])));
  return checked.flat();
}
