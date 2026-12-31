import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseAgentFile } from "../src/agents.js";
import { discoverPlugins, renderPlugins } from "../src/plugins.js";
import { getProvider } from "../src/providers.js";

async function fixtureClaudeHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "harness-claude-"));
  const claudeDir = join(home, ".claude");
  const superDir = join(claudeDir, "plugins", "cache", "loja", "super", "1.2.0");
  const offDir = join(claudeDir, "plugins", "cache", "loja", "off", "0.9.0");
  for (const dir of [join(superDir, ".claude-plugin"), join(superDir, "commands"), join(superDir, "agents"), join(superDir, "skills", "revisao"), join(superDir, "hooks"), join(superDir, "mods"), join(offDir, ".claude-plugin")]) {
    await mkdir(dir, { recursive: true });
  }
  await writeFile(join(superDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "super", version: "1.2.0", description: "Plugin de teste" }));
  await writeFile(join(superDir, "commands", "deploy.md"), "# deploy");
  await writeFile(join(superDir, "commands", "build.md"), "# build");
  await writeFile(join(superDir, "agents", "revisor.md"), "# revisor");
  await writeFile(join(superDir, "skills", "revisao", "SKILL.md"), "# revisão");
  await writeFile(join(superDir, "hooks", "hooks.json"), "{}");
  await writeFile(join(superDir, ".mcp.json"), "{}");
  await writeFile(join(superDir, "mods", "painel.ts"), "export {};");
  await writeFile(join(offDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "off" }));
  await writeFile(
    join(claudeDir, "plugins", "installed_plugins.json"),
    JSON.stringify({
      version: 2,
      plugins: {
        "super@loja": [{ scope: "user", installPath: superDir, version: "1.2.0" }],
        "off@loja": [{ scope: "user", installPath: offDir, version: "0.9.0" }],
      },
    }),
  );
  await writeFile(join(claudeDir, "settings.json"), JSON.stringify({ enabledPlugins: { "super@loja": true, "off@loja": false } }));
  return claudeDir;
}

describe("plugins do Claude Code (descoberta na máquina)", () => {
  it("lê o registro, o estado enabled e inventaria os componentes por convenção", async () => {
    const plugins = await discoverPlugins(await fixtureClaudeHome());
    expect(plugins.map((p) => p.name)).toEqual(["off", "super"]);
    const sup = plugins.find((p) => p.name === "super")!;
    expect(sup.marketplace).toBe("loja");
    expect(sup.version).toBe("1.2.0");
    expect(sup.enabled).toBe(true);
    expect(sup.components.commands).toEqual(["build", "deploy"]);
    expect(sup.components.agents).toEqual(["revisor"]);
    expect(sup.components.skills).toEqual(["revisao"]);
    expect(sup.components.hooks).toBe(true);
    expect(sup.components.mcp).toBe(true);
    expect(sup.components.mods).toEqual(["painel"]);
    expect(plugins.find((p) => p.name === "off")!.enabled).toBe(false);
    expect(renderPlugins(plugins)).toContain("super@loja");
  });

  it("sem ~/.claude/plugins, a descoberta é vazia — nunca um erro", async () => {
    const empty = await mkdtemp(join(tmpdir(), "harness-claude-"));
    expect(await discoverPlugins(empty)).toEqual([]);
  });
});

describe("marketplaces do Claude Code", () => {
  it("lê os marketplaces conhecidos e o catálogo, marcando o que já está instalado", async () => {
    const { discoverMarketplaces } = await import("../src/plugins.js");
    const claudeDir = await fixtureClaudeHome();
    const repoDir = join(claudeDir, "plugins", "marketplaces", "loja-repo");
    await mkdir(join(repoDir, ".claude-plugin"), { recursive: true });
    await writeFile(
      join(repoDir, ".claude-plugin", "marketplace.json"),
      JSON.stringify({ name: "loja", plugins: [{ name: "super", description: "Plugin de teste", version: "1.2.0" }, { name: "novo", description: "Ainda não instalado" }] }),
    );
    await writeFile(join(claudeDir, "plugins", "known_marketplaces.json"), JSON.stringify({ loja: { source: { source: "github", repo: "x/loja" }, installLocation: repoDir } }));
    const markets = await discoverMarketplaces(claudeDir);
    expect(markets).toHaveLength(1);
    expect(markets[0].name).toBe("loja");
    expect(markets[0].plugins.find((p) => p.name === "super")!.installed).toBe(true);
    expect(markets[0].plugins.find((p) => p.name === "novo")!.installed).toBe(false);
  });

  it("instalar delega pro CLI oficial (claude plugin install) — sem CLI, erro honesto", async () => {
    const { installPlugin } = await import("../src/plugins.js");
    const calls: string[][] = [];
    const ok = await installPlugin("novo@loja", async (args) => {
      calls.push(args);
      return { code: 0, stdout: "instalado" };
    });
    expect(ok.ok).toBe(true);
    expect(calls[0]).toEqual(["plugin", "install", "novo@loja"]);
    const semCli = await installPlugin("novo@loja", async () => {
      throw new Error("ENOENT");
    });
    expect(semCli.ok).toBe(false);
    expect(semCli.detail).toContain("claude");
  });
});

describe("agente declara plugins no frontmatter", () => {
  it("plugins vira lista no AgentDef", () => {
    const agent = parseAgentFile("---\nname: dev\nprovider: claude-code\nplugins: super, outro@loja\n---\nPrompt.", "dev.md");
    expect(agent.plugins).toEqual(["super", "outro@loja"]);
  });
});

describe("provider claude-code carrega os plugins da sessão", () => {
  const originalPath = process.env.PATH;
  afterEach(() => {
    process.env.PATH = originalPath;
  });

  it("passa --plugin-dir por plugin resolvido", async () => {
    const bin = await mkdtemp(join(tmpdir(), "harness-bin-"));
    const argvFile = join(bin, "argv.txt");
    await writeFile(
      join(bin, "claude"),
      `#!/bin/sh\necho "$@" > ${argvFile}\necho '{"type":"result","result":"ok","total_cost_usd":0}'\n`,
    );
    await chmod(join(bin, "claude"), 0o755);
    process.env.PATH = `${bin}:${originalPath}`;
    const provider = getProvider("claude-code");
    const result = await provider.run({ prompt: "oi", cwd: bin, pluginDirs: ["/plugins/super", "/plugins/off"] });
    expect(result.exitCode).toBe(0);
    const { readFile } = await import("node:fs/promises");
    const argv = await readFile(argvFile, "utf8");
    expect(argv).toContain("--plugin-dir /plugins/super");
    expect(argv).toContain("--plugin-dir /plugins/off");
  });
});
