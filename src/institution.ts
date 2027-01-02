import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { forgetConfig, loadConfig, saveConfig } from "./config.js";
import { configDir } from "./org.js";
import { discoverPlugins, loadPlugin, pluginId, resolvePluginDirs, type ClaudePlugin } from "./plugins.js";
import { spawnCapture } from "./providers.js";
import { agentEnv } from "./secrets.js";

const GIT_TIMEOUT_MS = 120_000;
const SHORT_REPO = /^[\w.-]+\/[\w.-]+$/;
const GITHUB_LOGIN = ["-c", "credential.https://github.com.helper=!gh auth git-credential"];
const GIT_URL = /^(https:\/\/|ssh:\/\/|git@[\w.-]+:)[^\s]+$/;

interface MarketplaceFile {
  name: string;
  plugins: { name: string; source?: unknown }[];
}

export interface Institution {
  name: string;
  plugins: ClaudePlugin[];
  external: string[];
}

export const marketplaceDir = (): string => join(configDir(), "marketplace");

export function marketplaceAddress(text: string): string {
  const address = text.trim();
  if (SHORT_REPO.test(address)) return `https://github.com/${address}.git`;
  if (!GIT_URL.test(address)) throw new Error("informe org/repositório ou o endereço git (https:// ou git@)");
  if (URL.canParse(address) && new URL(address).password) throw new Error("não coloque a senha no endereço");
  return address;
}

async function git(...args: string[]): Promise<string> {
  const { code, stdout, stderr } = await spawnCapture("git", [...GITHUB_LOGIN, ...args], homedir(), GIT_TIMEOUT_MS, undefined, { ...agentEnv(), GIT_TERMINAL_PROMPT: "0" });
  if (code !== 0) throw new Error(`o git não conseguiu ler o marketplace: ${stderr.trim().split("\n").at(-1) ?? `saída ${code}`}`);
  return stdout.trim();
}

function inside(root: string, source: unknown): string | undefined {
  if (typeof source !== "string") return undefined;
  const dir = resolve(root, source);
  const path = relative(root, dir);
  return path === ".." || path.startsWith(`..${sep}`) ? undefined : dir;
}

export async function readInstitution(root = marketplaceDir()): Promise<Institution | undefined> {
  if (!existsSync(root)) return undefined;
  const text = await readFile(join(root, ".claude-plugin", "marketplace.json"), "utf8").catch(() => {
    throw new Error("o repositório não é um marketplace do Claude Code: falta .claude-plugin/marketplace.json");
  });
  const { name, plugins: listed } = JSON.parse(text) as MarketplaceFile;
  const loaded = await Promise.all(
    listed.map(async ({ name: plugin, source }) => {
      const dir = inside(root, source);
      return (dir && (await loadPlugin(dir, name, true))) || plugin;
    }),
  );
  return { name, plugins: loaded.filter((item) => typeof item !== "string"), external: loaded.filter((item) => typeof item === "string") };
}

export async function linkInstitution(text: string): Promise<Institution> {
  const address = marketplaceAddress(text);
  await mkdir(dirname(marketplaceDir()), { recursive: true });
  const fresh = await mkdtemp(`${marketplaceDir()}-`);
  try {
    await git("clone", "--quiet", "--depth", "1", "--", address, fresh);
    const institution = (await readInstitution(fresh))!;
    await rm(marketplaceDir(), { recursive: true, force: true });
    await rename(fresh, marketplaceDir());
    await saveConfig({ marketplace: address });
    return institution;
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
}

const inMarketplace = (...args: string[]): Promise<string> => git("-C", marketplaceDir(), ...args);

export async function institutionIsBehind(): Promise<boolean> {
  if (!(await loadConfig()).marketplace || !existsSync(marketplaceDir())) return false;
  const [current, latest] = await Promise.all([inMarketplace("rev-parse", "HEAD"), inMarketplace("ls-remote", "origin", "HEAD")]);
  return !latest.startsWith(current);
}

export async function updateInstitution(): Promise<void> {
  await inMarketplace("fetch", "--quiet", "--depth", "1", "origin", "HEAD");
  await inMarketplace("reset", "--quiet", "--hard", "FETCH_HEAD");
}

export async function unlinkInstitution(): Promise<void> {
  await forgetConfig(["marketplace"]);
  await rm(marketplaceDir(), { recursive: true, force: true });
}

const institutionPlugins = async (): Promise<ClaudePlugin[]> => (await readInstitution().catch(() => undefined))?.plugins ?? [];

export async function allPlugins(claudeDir?: string): Promise<ClaudePlugin[]> {
  const [installed, institution] = await Promise.all([discoverPlugins(claudeDir), institutionPlugins()]);
  const ids = new Set(institution.map(pluginId));
  return [...institution, ...installed.filter((plugin) => !ids.has(pluginId(plugin)))];
}

export interface AgentPlugins {
  dirs: string[];
  missing: string[];
}

export async function pluginsFor(wanted: string[] = [], provider: string): Promise<AgentPlugins> {
  const [installed, institution] = await Promise.all([discoverPlugins(), institutionPlugins()]);
  const active = new Set(provider === "claude-code" ? installed.filter(({ enabled }) => enabled).map(pluginId) : []);
  const asked = resolvePluginDirs([...institution, ...installed], wanted);
  const shared = institution.filter((plugin) => !active.has(pluginId(plugin))).map(({ dir }) => dir);
  return { dirs: [...new Set([...asked.dirs, ...shared])], missing: asked.missing };
}
