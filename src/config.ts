import { dropOwnEnv, learnSecrets, setOwnEnv } from "./secrets.js";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Configuração do usuário (o que o wizard `connect` salva):
 * ~/.config/gaqno-harness/config.json com permissão 0600.
 * O que a pessoa conectou (chaves e quadro) vale mais que o shell; nos
 * ajustes (modelo, endereço do Ollama), o shell vence. Segredo nunca vai pro repo.
 */
export interface HarnessConfig {
  openrouterApiKey?: string;
  ollama?: { host: string; model: string };
  /** Modelo do OpenCode (provedor/modelo) para quem não declara um. */
  opencode?: { model: string };
  /** Plugins do Claude Code (nome@marketplace) que os agentes abrem desligados. */
  claude?: { skipPlugins: string[] };
  /** `project`: a chave do projeto acompanhado; sem ela, os épicos em andamento da pessoa em todo o site. */
  jira?: { baseUrl: string; email: string; apiToken: string; project?: string };
  github?: { token?: string; owner: string; ownerType: "org" | "user"; projectNumber: number };
  /** A organização (ou conta) do GitHub de onde as PRs podem vir. */
  org?: string;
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

/** Leva o arquivo para o ambiente deste processo. */
export async function applyConfigToEnv(path: string = CONFIG_PATH): Promise<void> {
  exportConfig(await loadConfig(path), (name) => !process.env[name]);
}

/** Salva o que a pessoa acabou de informar e passa a valer já, mesmo que o ambiente tivesse outro valor. */
export async function rememberConfig(partial: HarnessConfig, path: string = CONFIG_PATH): Promise<void> {
  await saveConfig(partial, path);
  exportConfig({ ...(await loadConfig(path)), ...partial }, (name) => tuningVars(partial)[name] !== undefined);
}

/** Apaga do arquivo o que foi guardado e tira do ambiente o que o harness pôs lá. O que veio do shell da pessoa volta a valer. */
export async function forgetConfig(keys: (keyof HarnessConfig)[], path: string = CONFIG_PATH): Promise<void> {
  const config = await loadConfig(path);
  for (const key of keys) delete config[key];
  await writeConfig(config, path);
  if (keys.includes("jira")) restoreShell(["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"]);
  if (keys.includes("openrouterApiKey")) restoreShell(["OPENROUTER_API_KEY"]);
  if (keys.includes("board")) restoreShell(["HARNESS_BOARD"]);
  exportConfig(config, (name) => !process.env[name]);
}

/** O que o harness pôs no ambiente a partir do arquivo, com o valor que o shell tinha. */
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

/** O ambiente como o shell o deixou: quem vai reler o arquivo não pode herdar um valor velho dele. */
export function envWithoutConfig(): NodeJS.ProcessEnv {
  return { ...process.env, ...Object.fromEntries(exported) };
}

/** Relê o arquivo depois que outro processo mexeu nele. */
export async function reloadConfigEnv(path: string = CONFIG_PATH): Promise<void> {
  restoreShell(exported.keys());
  await applyConfigToEnv(path);
}

/** O quadro em uso: o escolhido ou, sem escolha gravada, o que estiver preenchido. */
export const activeBoard = (cfg: HarnessConfig): string | undefined => cfg.board?.provider ?? (cfg.jira ? "jira" : cfg.github ? "github" : undefined);

/** As credenciais e o quadro vão como conjunto: meio Jira do shell com meio do arquivo leria a conta errada. */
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
