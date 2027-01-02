import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export const memoryDataDir = (env: NodeJS.ProcessEnv = process.env): string =>
  env.AI_MEMORY_DATA_DIR || join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "ai-memory");

const BIND = /^bind = "([^"]+):(\d+)"/m;
const SERVER_URL = /^server_url = "([^"]+)"/m;
const PORTS_TO_TRY = 50;
const HEALTH_TIMEOUT_MS = 1_000;

export interface MemoryServer {
  host: string;
  port: number;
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

const isMemory = (host: string, port: number): Promise<boolean> =>
  fetch(`http://${host}:${port}/healthz`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) }).then(
    (res) => Boolean(res.headers.get("content-type")?.includes("application/json")),
    () => false,
  );

export async function moveToFreePort(dir = memoryDataDir()): Promise<number | undefined> {
  const server = await readMemoryServer(dir);
  if (!server || (await isFree(server.host, server.port)) || (await isMemory(server.host, server.port))) return undefined;
  for (let port = server.port + 1; port <= server.port + PORTS_TO_TRY; port++) {
    if (!(await isFree(server.host, port))) continue;
    const text = await readFile(configPath(dir), "utf8");
    await writeFile(configPath(dir), text.replace(BIND, () => `bind = "${server.host}:${port}"`));
    return port;
  }
  throw new Error(`a porta ${server.port} está ocupada por outro programa, e as ${PORTS_TO_TRY} seguintes também`);
}
