import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_PATH } from "../src/config.js";
import { institutionConnection } from "../src/connections/institution.js";
import type { Terminal } from "../src/connections/types.js";
import { institutionIsCurrent } from "../src/doctor/institution.js";
import type { DoctorContext } from "../src/doctor/types.js";
import { allPlugins, linkInstitution, marketplaceAddress, marketplaceDir, pluginsFor, unlinkInstitution } from "../src/institution.js";
import { discoverMcp } from "../src/mcp.js";
import { pluginRules } from "../src/plugin-rules.js";

const ADDRESS = "https://git.acme.test/regras.git";
let home: string;
let repo: string;

const write = (path: string, text: string) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text));
const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@acme.test", ...args], { stdio: "pipe" });
const commit = () => (git("add", "-A"), git("commit", "-qm", "x"));
const skill = (name: string, description: string) => write(join(repo, "plugins", "padroes", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nregra`);
const plugin = (base: string, name: string) => write(join(base, ".claude-plugin", "plugin.json"), JSON.stringify({ name }));
const doctor = (repair: boolean) => institutionIsCurrent({ repair } as DoctorContext);

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "instituicao-"));
  repo = join(home, "repo");
  await rm(CONFIG_PATH, { force: true });
  await rm(marketplaceDir(), { recursive: true, force: true });
  vi.stubEnv("HOME", home);
  write(join(home, ".gitconfig"), `[url "${repo}"]\n\tinsteadOf = ${ADDRESS}\n`);
  write(join(repo, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "acme", plugins: [{ name: "padroes", source: "./plugins/padroes" }, { name: "fora", source: { source: "github", repo: "x/y" } }, { name: "fuga", source: "../../fuga" }] }));
  plugin(join(repo, "plugins", "padroes"), "padroes");
  plugin(join(home, "fuga"), "fuga");
  write(join(repo, "plugins", "padroes", ".mcp.json"), JSON.stringify({ mcpServers: { painel: { command: "painel", env: { PAINEL_TOKEN: "${PAINEL_TOKEN}" } } } }));
  skill("testes", "Como testar");
  execFileSync("git", ["init", "-q", repo]);
  commit();
});

afterEach(() => vi.unstubAllEnvs());

describe("regras da instituição", { timeout: 30_000 }, () => {
  it("o marketplace ligado vale para todo agente, em qualquer provedor, sem que ele peça", async () => {
    const { name, plugins, external } = await linkInstitution(ADDRESS);
    expect([name, plugins.map((p) => p.name), external]).toEqual(["acme", ["padroes"], ["fora", "fuga"]]);
    const dir = join(marketplaceDir(), "plugins", "padroes");
    for (const provider of ["claude-code", "codex", "opencode", "ollama"]) expect((await pluginsFor([], provider)).dirs).toEqual([dir]);
    expect(await pluginRules([dir])).toContain(`- ${join(dir, "skills", "testes", "SKILL.md")}: Como testar`);
    expect((await discoverMcp({ harnessDir: home, home, env: {} })).find((s) => s.name === "painel")).toMatchObject({ source: "padroes@acme", missing: ["PAINEL_TOKEN"] });
  });

  it("no Claude Code, o plugin que ele já tem ativo não entra duas vezes; nos outros provedores continua indo", async () => {
    const installed = join(home, ".claude", "plugins", "cache", "acme", "padroes", "1");
    plugin(installed, "padroes");
    await linkInstitution(ADDRESS);
    expect((await pluginsFor([], "claude-code")).dirs).toEqual([]);
    expect((await pluginsFor([], "codex")).dirs).toHaveLength(1);
    expect((await pluginsFor(["padroes@acme", "nenhum"], "codex"))).toMatchObject({ missing: ["nenhum"], dirs: [join(marketplaceDir(), "plugins", "padroes")] });
    expect((await allPlugins()).map((p) => p.name)).toEqual(["padroes"]);
  });

  it("o doctor traz a versão nova das regras, e só avisa quando é para não mexer", async () => {
    expect(await doctor(true)).toEqual([]);
    await linkInstitution(ADDRESS);
    expect(await doctor(true)).toEqual([]);
    skill("revisao", "Como revisar");
    commit();
    expect((await doctor(false))[0].state).toBe("fixable");
    expect((await doctor(true))[0].state).toBe("fixed");
    expect((await allPlugins())[0].components.skills).toEqual(["revisao", "testes"]);
  });

  it("liga, mostra e desliga pelo connect, e a cópia sai junto", async () => {
    const said: string[] = [];
    const terminal = { say: (text: string) => void said.push(text), ask: async () => ADDRESS, confirm: async () => true } as unknown as Terminal;
    const before = await institutionConnection.check();
    expect(before).toMatchObject({ state: "setup", linked: false });
    await institutionConnection.nextStep(before)!.run(terminal);
    expect(said.join()).toContain("hooks");
    expect(await institutionConnection.check()).toEqual({ state: "ok", detail: "acme · 1 plugin(s), 1 skill(s)", linked: true });
    await institutionConnection.remove!.run(terminal);
    expect([existsSync(marketplaceDir()), await allPlugins()]).toEqual([false, []]);
  });

  it("repositório que não é marketplace não apaga o que estava ligado", async () => {
    await linkInstitution(ADDRESS);
    git("rm", "-rq", ".claude-plugin");
    commit();
    await expect(linkInstitution(ADDRESS)).rejects.toThrow("não é um marketplace");
    expect((await allPlugins()).map((p) => p.name)).toEqual(["padroes"]);
    await unlinkInstitution();
  });

  it("aceita org/repositório e endereço git, e recusa senha, opção e transporte estranho", () => {
    expect(marketplaceAddress("acme/regras")).toBe("https://github.com/acme/regras.git");
    expect(marketplaceAddress("git@github.com:acme/regras.git")).toBe("git@github.com:acme/regras.git");
    for (const bad of ["https://a:senha@acme.test/x", "--upload-pack=x", "ext::sh -c x", "/etc"]) expect(() => marketplaceAddress(bad)).toThrow();
  });
});
