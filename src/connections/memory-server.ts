import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

/** Onde o ai-memory guarda a configuração dele. */
export const memoryDataDir = (env: NodeJS.ProcessEnv = process.env): string =>
  env.AI_MEMORY_DATA_DIR || join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "ai-memory");

const BIND = /^bind = "([^"]+):(\d+)"/m;
const SERVER_URL = /^server_url = "([^"]+)"/m;
/** Quantas portas acima da ocupada valem a tentativa. */
const PORTS_TO_TRY = 50;

export interface MemoryServer {
  host: string;
  port: number;
  /** Endereço de um servidor que já existe, escrito pela pessoa: o harness não liga outro. */
  external?: string;
}

const configPath = (dir: string): string => join(dir, "config.toml");

export async function readMemoryServer(dir = memoryDataDir()): Promise<MemoryServer | undefined> {
  if (!existsSync(configPath(dir))) return undefined;
  const text = await readFile(configPath(dir), "utf8");
  const bind = BIND.exec(text);
  return bind ? { host: bind[1], port: Number(bind[2]), external: SERVER_URL.exec(text)?.[1] } : undefined;
}

const isFree = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });

/**
 * Troca a porta na configuração quando outro programa já a ocupa, e devolve
 * a nova. Só se chama com o ai-memory fora do ar: quem ocupa não é ele.
 */
export async function moveToFreePort(dir = memoryDataDir()): Promise<number | undefined> {
  const server = await readMemoryServer(dir);
  if (!server || (await isFree(server.host, server.port))) return undefined;
  for (let port = server.port + 1; port <= server.port + PORTS_TO_TRY; port++) {
    if (!(await isFree(server.host, port))) continue;
    const text = await readFile(configPath(dir), "utf8");
    await writeFile(configPath(dir), text.replace(BIND, () => `bind = "${server.host}:${port}"`));
    return port;
  }
  throw new Error(`a porta ${server.port} está ocupada por outro programa, e as ${PORTS_TO_TRY} seguintes também`);
}
