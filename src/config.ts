import { learnSecrets, setOwnEnv } from "./secrets.js";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Configuração do usuário (o que o wizard `connect` salva):
 * ~/.config/gaqno-harness/config.json com permissão 0600.
 * Precedência: ambiente > arquivo. Nada de segredo vai pro repo, nunca.
 */
export interface HarnessConfig {
  openrouterApiKey?: string;
  ollama?: { host: string; model: string };
  jira?: { baseUrl: string; email: string; apiToken: string };
  github?: { token?: string; owner: string; ownerType: "org" | "user"; projectNumber: number };
  /** Board ativo: qual BoardProvider o harness usa (jira | github). */
  board?: { provider: string };
  /** Limites por provider pra janela de 5h (o board mostra o consumo contra eles). */
  budgets?: Record<string, { costUsd?: number; tokens?: number }>;
}

export const CONFIG_PATH = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "gaqno-harness", "config.json");

export async function loadConfig(path: string = CONFIG_PATH): Promise<HarnessConfig> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as HarnessConfig;
  } catch {
    return {};
  }
}

export async function saveConfig(partial: HarnessConfig, path: string = CONFIG_PATH): Promise<void> {
  const merged = { ...(await loadConfig(path)), ...partial };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(merged, null, 2), { mode: 0o600 });
  await chmod(path, 0o600);
}

/** Preenche o ambiente com o que estiver no arquivo e faltar no ambiente (ambiente sempre vence). */
export async function applyConfigToEnv(path: string = CONFIG_PATH): Promise<void> {
  const cfg = await loadConfig(path);
  learnSecrets(cfg.openrouterApiKey, cfg.jira?.apiToken, cfg.github?.token);
  if (cfg.openrouterApiKey && !process.env.OPENROUTER_API_KEY) setOwnEnv("OPENROUTER_API_KEY", cfg.openrouterApiKey);
  if (cfg.ollama) {
    if (!process.env.OLLAMA_HOST) process.env.OLLAMA_HOST = cfg.ollama.host;
    if (!process.env.OLLAMA_MODEL) process.env.OLLAMA_MODEL = cfg.ollama.model;
  }
  if (cfg.jira) {
    if (!process.env.JIRA_BASE_URL) setOwnEnv("JIRA_BASE_URL", cfg.jira.baseUrl);
    if (!process.env.JIRA_EMAIL) setOwnEnv("JIRA_EMAIL", cfg.jira.email);
    if (!process.env.JIRA_API_TOKEN) setOwnEnv("JIRA_API_TOKEN", cfg.jira.apiToken);
  }
}
