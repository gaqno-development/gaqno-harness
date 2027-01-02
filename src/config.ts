import { dropOwnEnv, learnSecrets, setOwnEnv } from "./secrets.js";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { configDir } from "./org.js";
import { dirname, join } from "node:path";

export interface HarnessConfig {
  openrouterApiKey?: string;
  ollama?: { host: string; model: string };
  opencode?: { model: string };
  openrouter?: { model: string };
  claude?: { skipPlugins: string[] };
  jira?: { baseUrl: string; email: string; apiToken: string; project?: string };
  github?: { token?: string; owner: string; ownerType: "org" | "user"; projectNumber: number };
  org?: string;
  marketplace?: string;
  mcpKeys?: Record<string, Record<string, string>>;
  board?: { provider: string };
  budgets?: Record<string, { costUsd?: number; tokens?: number }>;
}

export const CONFIG_PATH = join(configDir(), "config.json");

export async function loadConfig(path: string = CONFIG_PATH): Promise<HarnessConfig> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as HarnessConfig;
  } catch {
    return {};
  }
}

export async function saveConfig(partial: HarnessConfig, path: string = CONFIG_PATH): Promise<void> {
  await writeConfig({ ...(await loadConfig(path)), ...partial }, path);
}

async function writeConfig(config: HarnessConfig, path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(config, null, 2), { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function applyConfigToEnv(path: string = CONFIG_PATH): Promise<void> {
  exportConfig(await loadConfig(path), (name) => !process.env[name]);
}

export async function rememberConfig(partial: HarnessConfig, path: string = CONFIG_PATH): Promise<void> {
  await saveConfig(partial, path);
  exportConfig({ ...(await loadConfig(path)), ...partial }, (name) => tuningVars(partial)[name] !== undefined);
}

export async function forgetConfig(keys: (keyof HarnessConfig)[], path: string = CONFIG_PATH): Promise<void> {
  const config = await loadConfig(path);
  for (const key of keys) delete config[key];
  await writeConfig(config, path);
  if (keys.includes("jira")) restoreShell(["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"]);
  if (keys.includes("openrouterApiKey")) restoreShell(["OPENROUTER_API_KEY"]);
  if (keys.includes("board")) restoreShell(["HARNESS_BOARD"]);
  exportConfig(config, (name) => !process.env[name]);
}

const exported = new Map<string, string | undefined>();

function restoreShell(names: Iterable<string>): void {
  for (const name of [...names]) {
    if (!exported.has(name)) continue;
    const original = exported.get(name);
    exported.delete(name);
    dropOwnEnv(name);
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  }
}

export function envWithoutConfig(): NodeJS.ProcessEnv {
  return { ...process.env, ...Object.fromEntries(exported) };
}

export async function reloadConfigEnv(path: string = CONFIG_PATH): Promise<void> {
  restoreShell(exported.keys());
  await applyConfigToEnv(path);
}

export const activeBoard = (cfg: HarnessConfig): string | undefined => cfg.board?.provider ?? (cfg.jira ? "jira" : cfg.github ? "github" : undefined);

const chosenVars = (cfg: HarnessConfig): Record<string, string | undefined> => ({
  OPENROUTER_API_KEY: cfg.openrouterApiKey,
  JIRA_BASE_URL: cfg.jira?.baseUrl,
  JIRA_EMAIL: cfg.jira?.email,
  JIRA_API_TOKEN: cfg.jira?.apiToken,
  HARNESS_BOARD: activeBoard(cfg),
});
const tuningVars = (cfg: HarnessConfig): Record<string, string | undefined> => ({
  OLLAMA_HOST: cfg.ollama?.host,
  OLLAMA_MODEL: cfg.ollama?.model,
  HARNESS_OPENCODE_MODEL: cfg.opencode?.model,
  HARNESS_OPENROUTER_MODEL: cfg.openrouter?.model,
  HARNESS_CLAUDE_SKIP_PLUGINS: cfg.claude?.skipPlugins.join(","),
});

function put(vars: Record<string, string | undefined>, set: (name: string, value: string) => void): void {
  for (const [name, value] of Object.entries(vars)) {
    if (!value) continue;
    if (!exported.has(name)) exported.set(name, process.env[name]);
    set(name, value);
  }
}

function exportConfig(cfg: HarnessConfig, tuningWanted: (name: string) => boolean): void {
  learnSecrets(cfg.openrouterApiKey, cfg.jira?.apiToken, cfg.github?.token);
  put(chosenVars(cfg), setOwnEnv);
  put(Object.fromEntries(Object.entries(tuningVars(cfg)).filter(([name]) => tuningWanted(name))), (name, value) => void (process.env[name] = value));
}
