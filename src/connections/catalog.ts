import { activeEpicSource } from "../epic-source.js";
import { getProvider } from "../providers.js";
import { boardConnection } from "./board.js";
import { CLI_AGENTS, cliAgentConnection } from "./cli-agents.js";
import { memoryConnection } from "./memory.js";
import { ollamaConnection, openRouterConnection } from "./models.js";
import { pullsConnection } from "./pulls.js";
import { isUsable, type Connection, type ConnectionGroup, type Health } from "./types.js";

/** Tudo que o harness sabe conectar, na ordem da tela. */
export const CONNECTIONS: Connection[] = [...CLI_AGENTS.map(cliAgentConnection), openRouterConnection, ollamaConnection, boardConnection, pullsConnection, memoryConnection];

export interface CheckedConnection {
  connection: Pick<Connection, "id" | "label" | "group">;
  health?: Health;
}

/** Nenhuma depende da outra: juntas, a espera é a da mais lenta, e não a soma. */
export const checkAll = (connections = CONNECTIONS): Promise<CheckedConnection[]> =>
  Promise.all(connections.map(async (connection) => ({ connection, health: await connection.check() })));

/** O que ainda impede de trabalhar: é preciso uma IA e o quadro; o resto é opcional. */
export function missingEssentials(checked: CheckedConnection[]): string[] {
  const has = (...groups: ConnectionGroup[]) => checked.some((c) => groups.includes(c.connection.group) && isUsable(c.health));
  return [...(has("agent", "model") ? [] : ["uma IA"]), ...(has("board") ? [] : ["o quadro"])];
}

/**
 * O essencial está configurado nesta máquina? Só olha o que é local (CLI
 * instalado e quadro preenchido), para a tela abrir sem esperar a rede. Quadro que
 * recusa o acesso aparece na própria aba de épicos.
 */
export async function readyLocally(): Promise<boolean> {
  if (!(await activeEpicSource())) return false;
  return (await providersOnPath()).length > 0;
}

/** Os provedores de CLI cujo programa está no PATH, na ordem de CLI_AGENTS. */
export async function providersOnPath(): Promise<string[]> {
  const checked = await Promise.all(CLI_AGENTS.map(async ({ id }) => ((await getProvider(id).available()).ok ? [id] : [])));
  return checked.flat();
}
