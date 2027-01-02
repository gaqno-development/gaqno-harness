import { dropOwnEnv, learnSecrets, setOwnEnv } from "./secrets.js";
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
  /** Modelo do OpenCode (provedor/modelo) para quem não declara um. */
  opencode?: { model: string };
  /** Plugins do Claude Code (nome@marketplace) que os agentes abrem desligados. */
  claude?: { skipPlugins: string[] };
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
  await writeConfig({ ...(await loadConfig(path)), ...partial }, path);
}

async function writeConfig(config: HarnessConfig, path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(config, null, 2), { mode: 0o600 });
  await chmod(path, 0o600);
}

/** Preenche o ambiente com o que estiver no arquivo e faltar no ambiente (ambiente sempre vence). */
export async function applyConfigToEnv(path: string = CONFIG_PATH): Promise<void> {
  exportConfig(await loadConfig(path), (name) => !process.env[name]);
}

/** Salva o que a pessoa acabou de informar e passa a valer já, mesmo que o ambiente tivesse outro valor. */
export async function rememberConfig(partial: HarnessConfig, path: string = CONFIG_PATH): Promise<void> {
  await saveConfig(partial, path);
  exportConfig(partial, () => true);
}

/** Apaga do arquivo o que foi guardado e tira do ambiente o que o harness pôs lá. O que veio do shell da pessoa fica. */
export async function forgetConfig(keys: (keyof HarnessConfig)[], path: string = CONFIG_PATH): Promise<void> {
  const config = await loadConfig(path);
  for (const key of keys) delete config[key];
  await writeConfig(config, path);
  if (keys.includes("jira")) dropOwnEnv("JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN");
  if (keys.includes("openrouterApiKey")) dropOwnEnv("OPENROUTER_API_KEY");
}

function exportConfig(cfg: HarnessConfig, wanted: (name: string) => boolean): void {
  learnSecrets(cfg.openrouterApiKey, cfg.jira?.apiToken, cfg.github?.token);
  const own = { OPENROUTER_API_KEY: cfg.openrouterApiKey, JIRA_BASE_URL: cfg.jira?.baseUrl, JIRA_EMAIL: cfg.jira?.email, JIRA_API_TOKEN: cfg.jira?.apiToken };
  const shared = { OLLAMA_HOST: cfg.ollama?.host, OLLAMA_MODEL: cfg.ollama?.model, HARNESS_OPENCODE_MODEL: cfg.opencode?.model, HARNESS_CLAUDE_SKIP_PLUGINS: cfg.claude?.skipPlugins.join(",") };
  for (const [name, value] of Object.entries(own)) if (value && wanted(name)) setOwnEnv(name, value);
  for (const [name, value] of Object.entries(shared)) if (value && wanted(name)) process.env[name] = value;
}
