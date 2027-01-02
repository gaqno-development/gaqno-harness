import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { missingEssentials, type CheckedConnection } from "../src/connections/catalog.js";
import { chooseFrom } from "../src/connections/choose.js";
import { CLI_AGENTS, cliAgentConnection } from "../src/connections/cli-agents.js";
import { install } from "../src/connections/install.js";
import { getProvider } from "../src/providers.js";
import { connectionReport } from "../src/connections/report.js";
import type { ConnectionGroup, HealthState, Terminal } from "../src/connections/types.js";

/** Um terminal que responde o combinado e anota o que rodou. */
function fakeTerminal(answers: string[] = [], onRun: (line: string) => number = () => 0) {
  const ran: string[] = [];
  const said: string[] = [];
  const next = async () => answers.shift() ?? "";
  const terminal: Terminal = {
    say: (text) => void said.push(text),
    ask: next,
    askSecret: next,
    confirm: async () => (await next()) === "s",
    run: async (command, args) => {
      const line = [command, ...args].join(" ");
      ran.push(line);
      return onRun(line);
    },
  };
  return { terminal, ran, said };
}

/** Um PATH só com os programas dados, para não depender do que há nesta máquina. */
function pathWith(programs: Record<string, string>): (name: string, script: string) => void {
  const dir = mkdtempSync(join(tmpdir(), "harness-bin-"));
  const add = (name: string, script: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  for (const [name, script] of Object.entries(programs)) add(name, script);
  vi.stubEnv("PATH", `${dir}:/bin:/usr/bin`);
  return add;
}
const agent = (id: string) => cliAgentConnection(CLI_AGENTS.find((spec) => spec.id === id)!);

afterEach(() => vi.unstubAllEnvs());

describe("conta de cada agente de terminal", () => {
  const read = (id: string, code: number, output: string) => CLI_AGENTS.find((spec) => spec.id === id)!.account.read({ code, output });

  it("Claude Code: mostra o plano e nunca o e-mail", () => {
    const health = read("claude-code", 0, JSON.stringify({ loggedIn: true, subscriptionType: "team", email: "pessoa@empresa.com" }));
    expect(health).toEqual({ state: "ok", detail: "plano team" });
    expect(read("claude-code", 1, '{"loggedIn": false}').state).toBe("login");
  });

  it("Codex: a saída do comando diz se há conta", () => {
    expect(read("codex", 0, "Logged in using ChatGPT")).toEqual({ state: "ok", detail: "conta ChatGPT" });
    expect(read("codex", 1, "Not logged in").state).toBe("login");
  });

  it("OpenCode: lista as contas sem repetir, com o modelo em uso", () => {
    vi.stubEnv("HARNESS_OPENCODE_MODEL", "go/kimi");
    const health = read("opencode", 0, "OpenCode Go       OpenCode Go    stored\nConsole  Pessoal   stored\nConsole  Outra   stored");
    expect(health).toEqual({ state: "ok", detail: "OpenCode Go, Console · modelo go/kimi" });
    expect(read("opencode", 0, "No authenticated integrations").state).toBe("login");
  });

  it("Antigravity: falha que não fala de conta não vira pedido de login", () => {
    expect(read("antigravity", 0, "gemini").state).toBe("ok");
    expect(read("antigravity", 1, "Please sign in").state).toBe("login");
    expect(read("antigravity", 2, "unknown command").state).toBe("unverified");
  });
});

describe("do zero ao conectado", () => {
  const NPM = 'echo /usr/lib/node';
  const shell = (command: string) => `bash -c set -o pipefail; ${command}`;

  it("sem o programa, instala e segue para o login; sem acesso à pasta global, usa a do usuário", async () => {
    const add = pathWith({ npm: NPM });
    const codex = agent("codex");
    const health = await codex.check();
    expect(health.state).toBe("install");
    const { terminal, ran } = fakeTerminal([], (line) => {
      if (line.startsWith("bash")) add("codex", '[ -f "$0.conta" ] && echo "Logged in using ChatGPT" || exit 1');
      if (line === "codex login") add("codex.conta", "");
      return 0;
    });
    await codex.nextStep(health)!.run(terminal);
    expect(ran).toEqual([shell('npm i -g @openai/codex --prefix "$HOME/.local"'), "codex login"]);
    expect((await codex.check()).state).toBe("ok");
  });

  it("conta que já existia não pede login de novo", async () => {
    const add = pathWith({ npm: NPM });
    const { terminal, ran } = fakeTerminal([], () => (add("codex", 'echo "Logged in using ChatGPT"'), 0));
    await agent("codex").nextStep({ state: "install", detail: "" })!.run(terminal);
    expect(ran).toHaveLength(1);
  });

  it("instalação que falha, ou que não deixa o programa no PATH, diz o que rodar à mão", async () => {
    pathWith({ npm: NPM });
    const step = agent("codex").nextStep({ state: "install", detail: "" })!;
    await expect(step.run(fakeTerminal([], () => 1).terminal)).rejects.toThrow("saída 1");
    await expect(step.run(fakeTerminal().terminal)).rejects.toThrow("Rode à mão: npm i -g @openai/codex");
  });

  it("o que o instalador precisa entra antes, pelo gerenciador de pacotes do sistema", async () => {
    const add = pathWith({ "apt-get": "exit 0" });
    const { terminal, ran } = fakeTerminal([], (line) => (line.includes("apt-get") && add("zz-ferramenta", ""), 0));
    await install(terminal, { command: "zz-ferramenta instala", needs: ["zz-ferramenta"] });
    expect(ran).toEqual([shell("sudo apt-get update && sudo apt-get install -y zz-ferramenta"), shell("zz-ferramenta instala")]);
    await expect(install(fakeTerminal().terminal, { command: "x", needs: ["zz-outra"] })).rejects.toThrow("o zz-outra não foi instalado");
  });

  it("OpenCode 1 não conta como pronto: pede atualização e aproveita a conta que já havia", async () => {
    const add = pathWith({ curl: "", tar: "", opencode: "echo 1.19.6" });
    const opencode = agent("opencode");
    const health = await opencode.check();
    expect(health).toEqual({ state: "outdated", detail: "versão 1.19.6, antiga para o harness" });
    expect((await getProvider("opencode").available()).ok).toBe(false);
    const step = opencode.nextStep(health)!;
    expect(step.label).toBe("atualizar");
    const { terminal, ran } = fakeTerminal([], () => (add("opencode", 'case "$1" in --version) echo "opencode v2.7.0";; *) echo "OpenRouter  API key  stored";; esac'), 0));
    await step.run(terminal);
    expect(ran).toEqual([shell("curl -fsSL https://opencode.ai/install | bash")]);
    expect(await opencode.check()).toMatchObject({ state: "ok", detail: "OpenRouter" });
  });

  it("login que não termina vira erro; conta já conectada não pede nada", async () => {
    const claude = agent("claude-code");
    await expect(claude.nextStep({ state: "login", detail: "" })!.run(fakeTerminal([], () => 1).terminal)).rejects.toThrow("não terminou");
    expect(claude.nextStep({ state: "ok", detail: "" })).toBeUndefined();
  });

  it("resposta ilegível do programa não derruba a tela", async () => {
    pathWith({ claude: "echo nada-de-json" });
    expect((await agent("claude-code").check()).state).toBe("unverified");
  });
});

describe("o essencial", () => {
  const has = (group: ConnectionGroup, state: HealthState): CheckedConnection => ({ connection: { id: group, label: group, group }, health: { state, detail: "" } });

  it("uma IA e o quadro bastam; o resto é opcional", () => {
    expect(missingEssentials([has("agent", "ok"), has("model", "offline"), has("board", "ok"), has("memory", "offline")])).toEqual([]);
    expect(missingEssentials([has("agent", "login"), has("model", "setup"), has("board", "setup")])).toEqual(["uma IA", "o quadro"]);
  });

  it("sem terminal, o relatório diz o que falta e como resolver", () => {
    const out = connectionReport([has("agent", "ok"), has("board", "setup")]);
    expect(out).toContain("conectado");
    expect(out).toContain("Falta conectar o quadro");
    expect(out).toContain("gaqno-harness connect");
  });
});

it("quadro guardado que não responde aparece como pendente, e dá para remover", async () => {
  vi.stubEnv("XDG_CONFIG_HOME", mkdtempSync(join(tmpdir(), "harness-cfg-")));
  vi.resetModules();
  const { rememberConfig, loadConfig } = await import("../src/config.js");
  const { boardConnection } = await import("../src/connections/board.js");
  await rememberConfig({ jira: { baseUrl: "http://127.0.0.1:9", email: "a@b.c", apiToken: "t" }, board: { provider: "jira" } });
  const health = await boardConnection.check();
  expect(health).toMatchObject({ state: "setup", linked: true });
  await boardConnection.remove!.run(fakeTerminal(["n"]).terminal);
  expect((await loadConfig()).jira).toBeDefined();
  await boardConnection.remove!.run(fakeTerminal(["s"]).terminal);
  expect(await loadConfig()).toEqual({});
  expect((await boardConnection.check()).linked).toBeUndefined();
});

it("escolha em lista: número, filtro até sobrar um, e Enter desiste", async () => {
  const models = ["go/kimi", "go/glm", "zen/kimi"];
  const choose = (...answers: string[]) => chooseFrom(fakeTerminal(answers).terminal, "Modelo", models);
  expect(await choose("2")).toBe("go/glm");
  expect(await choose("glm")).toBe("go/glm");
  expect(await choose("kimi", "2")).toBe("zen/kimi");
  expect(await choose("nada", "1")).toBe("go/kimi");
  expect(await choose("")).toBeUndefined();
});
