import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Plugins do Claude Code: a descoberta lê o que a máquina já tem —
 * o registro `~/.claude/plugins/installed_plugins.json`, o cache
 * `~/.claude/plugins/cache/<marketplace>/<plugin>/<versão>/` e o
 * estado em `~/.claude/settings.json` (enabledPlugins). Um plugin é
 * um diretório com `.claude-plugin/plugin.json` e componentes por
 * convenção: commands/*.md, agents/*.md, skills/<nome>/SKILL.md,
 * hooks/hooks.json, .mcp.json e mods/* (JS/TS que roda dentro do
 * Claude Code). Nada aqui instala ou altera o Claude Code: o harness
 * enxerga os mods e os carrega por sessão via --plugin-dir.
 */
export interface PluginComponents {
  commands: string[];
  agents: string[];
  skills: string[];
  hooks: boolean;
  mcp: boolean;
  mods: string[];
}

export interface ClaudePlugin {
  /** Nome do manifesto (o namespace do plugin). */
  name: string;
  marketplace?: string;
  version?: string;
  description?: string;
  enabled: boolean;
  /** Diretório de instalação (a raiz do plugin). */
  dir: string;
  components: PluginComponents;
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

async function listNames(dir: string, keep: (name: string) => boolean): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => keep(e.name)).map((e) => e.name).sort();
}

async function inventory(dir: string): Promise<PluginComponents> {
  const commands = (await listNames(join(dir, "commands"), (n) => n.endsWith(".md"))).map((n) => n.replace(/\.md$/, ""));
  const agents = (await listNames(join(dir, "agents"), (n) => n.endsWith(".md"))).map((n) => n.replace(/\.md$/, ""));
  const skillDirs = await listNames(join(dir, "skills"), () => true);
  const skills: string[] = [];
  for (const name of skillDirs) {
    const has = await readFile(join(dir, "skills", name, "SKILL.md"), "utf8").catch(() => "");
    if (has) skills.push(name);
  }
  const hooks = Boolean(await readFile(join(dir, "hooks", "hooks.json"), "utf8").catch(() => ""));
  const mcp = Boolean(await readFile(join(dir, ".mcp.json"), "utf8").catch(() => ""));
  const mods = (await listNames(join(dir, "mods"), (n) => /\.(ts|js|mts|mjs)$/.test(n))).map((n) => n.replace(/\.(ts|js|mts|mjs)$/, ""));
  return { commands, agents, skills, hooks, mcp, mods };
}

async function loadPlugin(dir: string, marketplace: string | undefined, enabled: boolean): Promise<ClaudePlugin | null> {
  const manifest = (await readJson(join(dir, ".claude-plugin", "plugin.json"))) as { name?: string; version?: string; description?: string } | undefined;
  if (!manifest?.name) return null;
  return {
    name: manifest.name,
    marketplace,
    version: manifest.version,
    description: manifest.description,
    enabled,
    dir,
    components: await inventory(dir),
  };
}

/** Descobre os plugins instalados do Claude Code. Sem plugins, []. Nunca lança. */
export async function discoverPlugins(claudeDir: string = join(homedir(), ".claude")): Promise<ClaudePlugin[]> {
  const settings = (await readJson(join(claudeDir, "settings.json"))) as { enabledPlugins?: Record<string, boolean> } | undefined;
  const enabledMap = settings?.enabledPlugins ?? {};
  const found = new Map<string, ClaudePlugin>();
  const enabledFor = (key: string, name: string) => enabledMap[key] ?? enabledMap[name] ?? true;

  // 1) O registro oficial de instalados (v2): "nome@marketplace" → instalações.
  const registry = (await readJson(join(claudeDir, "plugins", "installed_plugins.json"))) as
    | { plugins?: Record<string, { installPath?: string; version?: string }[]> }
    | undefined;
  for (const [key, installs] of Object.entries(registry?.plugins ?? {})) {
    const marketplace = key.includes("@") ? key.split("@").pop() : undefined;
    for (const install of installs ?? []) {
      if (!install.installPath) continue;
      const plugin = await loadPlugin(install.installPath, marketplace, enabledFor(key, key.split("@")[0]));
      if (plugin) found.set(plugin.dir, plugin);
    }
  }

  // 2) O cache, pra o que o registro não cobrir: cache/<marketplace>/<plugin>/<versão>/.
  const cacheRoot = join(claudeDir, "plugins", "cache");
  for (const marketplace of await listNames(cacheRoot, () => true)) {
    for (const name of await listNames(join(cacheRoot, marketplace), () => true)) {
      for (const version of await listNames(join(cacheRoot, marketplace, name), () => true)) {
        const dir = join(cacheRoot, marketplace, name, version);
        if (found.has(dir)) continue;
        const plugin = await loadPlugin(dir, marketplace, enabledFor(`${name}@${marketplace}`, name));
        if (plugin) found.set(dir, plugin);
      }
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Resolve os nomes que um agente declarou pros diretórios instalados (nome ou nome@marketplace). */
export function resolvePluginDirs(plugins: ClaudePlugin[], wanted: string[]): { dirs: string[]; missing: string[] } {
  const dirs: string[] = [];
  const missing: string[] = [];
  for (const name of wanted) {
    const hit = plugins.find((p) => p.name === name || (p.marketplace && `${p.name}@${p.marketplace}` === name));
    if (hit) dirs.push(hit.dir);
    else missing.push(name);
  }
  return { dirs, missing };
}

export function renderPlugins(plugins: ClaudePlugin[]): string {
  if (!plugins.length) return "Nenhum plugin do Claude Code instalado nesta máquina (~/.claude/plugins vazio).";
  const lines = ["Plugins do Claude Code nesta máquina (ativos em todo run via claude-code; um agente pode pedir os seus no frontmatter `plugins:`):"];
  for (const p of plugins) {
    const c = p.components;
    const parts = [
      c.commands.length ? `${c.commands.length} comando(s)` : "",
      c.agents.length ? `${c.agents.length} agente(s)` : "",
      c.skills.length ? `${c.skills.length} skill(s)` : "",
      c.hooks ? "hooks" : "",
      c.mcp ? "mcp" : "",
      c.mods.length ? `mods: ${c.mods.join(", ")}` : "",
    ].filter(Boolean);
    lines.push(`${p.enabled ? "●" : "○"} ${p.name}${p.marketplace ? `@${p.marketplace}` : ""}${p.version ? ` v${p.version}` : ""} — ${parts.join(" · ") || "sem componentes"}${p.enabled ? "" : " (desligado)"}`);
    if (p.description) lines.push(`  ${p.description}`);
  }
  return lines.join("\n");
}

/** O bloco que o Maestro recebe: o que os agentes via claude-code têm à disposição. */
export function pluginsContext(plugins: ClaudePlugin[]): string {
  const active = plugins.filter((p) => p.enabled);
  if (!active.length) return "";
  const summary = active
    .map((p) => {
      const c = p.components;
      const bits = [...c.commands.map((x) => `/${p.name}:${x}`), ...c.skills.map((x) => `skill ${x}`), ...c.mods.map((x) => `mod ${x}`)];
      return `${p.name}@${p.marketplace ?? "?"}${bits.length ? ` (${bits.join(", ")})` : ""}`;
    })
    .join("; ");
  return `\n\nPLUGINS DO CLAUDE CODE ATIVOS NESTA MÁQUINA (valem pros agentes via claude-code): ${summary}.`;
}
