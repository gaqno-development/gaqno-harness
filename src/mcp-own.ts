import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadConfig, saveConfig } from "./config.js";
import type { RawServer } from "./mcp.js";
import { configDir } from "./org.js";

export type McpKeys = Record<string, Record<string, string>>;

export const ownServersPath = (): string => join(configDir(), "mcp.json");

export async function ownServers(path = ownServersPath()): Promise<Record<string, RawServer>> {
  const text = await readFile(path, "utf8").catch(() => "{}");
  try {
    return (JSON.parse(text) as { mcpServers?: Record<string, RawServer> }).mcpServers ?? {};
  } catch {
    throw new Error(`${path} não é um JSON válido`);
  }
}

async function writeServers(mcpServers: Record<string, RawServer>, path = ownServersPath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify({ mcpServers }, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

const without = <T>(map: Record<string, T>, name: string): Record<string, T> => Object.fromEntries(Object.entries(map).filter(([key]) => key !== name));

export const saveServer = async (name: string, server: RawServer): Promise<void> => writeServers({ ...(await ownServers()), [name]: server });
export const removeServer = async (name: string): Promise<void> => writeServers(without(await ownServers(), name));

export const savedKeys = async (): Promise<McpKeys> => (await loadConfig()).mcpKeys ?? {};
export const saveKeys = async (name: string, keys: Record<string, string>): Promise<void> => saveConfig({ mcpKeys: { ...(await savedKeys()), [name]: keys } });
export const forgetKeys = async (name: string): Promise<void> => saveConfig({ mcpKeys: without(await savedKeys(), name) });
