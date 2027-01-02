import { mkdtempSync, writeFileSync } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_PATH } from "../src/config.js";
import { addServer, mcpConnections, splitCommand } from "../src/connections/mcp-servers.js";
import type { Connection, Terminal } from "../src/connections/types.js";
import { discoverMcp, McpPool, resolveServer } from "../src/mcp.js";
import { ownServersPath, saveKeys } from "../src/mcp-own.js";
import { maskSecrets } from "../src/secrets.js";
import { applyConnectKey, initialConnectState, isBusy, updateRow, withTools } from "../src/tui/connect/state.js";
import { renderConnect } from "../src/tui/connect/view.js";

const FAKE = resolve("tests/fixtures/fake-mcp.mjs");
const COMMAND = `"${process.execPath}" "${FAKE}"`;

class Script implements Terminal {
  readonly said: string[] = [];
  readonly hidden: string[] = [];
  constructor(private readonly answers: string[], private readonly yes = true) {}
  say = (text: string): void => void this.said.push(text);
  ask = async (question: string): Promise<string> => (this.said.push(question), this.answers.shift() ?? "");
  askSecret = async (question: string): Promise<string> => (this.hidden.push(question), this.answers.shift() ?? "");
  confirm = async (): Promise<boolean> => this.yes;
  run = async (): Promise<number> => 0;
}

let dir: string;
const declare = (mcpServers: object) => writeFileSync(join(dir, "mcp.json"), JSON.stringify({ mcpServers }));
const connection = async (name: string): Promise<Connection> => (await mcpConnections(dir)).find(({ label }) => label === name)!;
const server = async (name: string) => (await discoverMcp({ harnessDir: dir, home: dir, env: {} })).find((def) => def.name === name);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "mcp-connect-"));
  vi.stubEnv("HOME", dir);
  await Promise.all([CONFIG_PATH, ownServersPath()].map((path) => rm(path, { force: true })));
});

afterEach(() => vi.unstubAllEnvs());

describe("chaves dos servidores MCP", () => {
  it("pede escondido o que é segredo, testa, guarda e não expõe o valor", async () => {
    declare({ painel: { command: process.execPath, args: [FAKE], env: { PAINEL_URL: "${PAINEL_URL}", PAINEL_TOKEN: "${PAINEL_TOKEN}" } } });
    const before = await connection("painel");
    const health = await before.check();
    expect(health).toEqual({ state: "setup", detail: "falta PAINEL_URL, PAINEL_TOKEN", linked: false });
    const terminal = new Script(["https://acme.test", "chave-do-painel-1"]);
    await before.nextStep(health)!.run(terminal);
    expect(terminal.hidden.join()).toContain("PAINEL_TOKEN");
    expect(terminal.said.join()).toContain("PAINEL_URL");
    expect(terminal.said.join()).toContain("5 ferramenta(s)");
    expect((await server("painel"))!.env).toEqual({ PAINEL_URL: "https://acme.test", PAINEL_TOKEN: "chave-do-painel-1" });
    expect((await stat(CONFIG_PATH)).mode & 0o777).toBe(0o600);
    expect(process.env.PAINEL_TOKEN).toBeUndefined();
    expect(maskSecrets("usei chave-do-painel-1")).toBe("usei ***");
    const after = await connection("painel");
    expect(await after.check()).toMatchObject({ state: "unverified", linked: true });
    expect(await after.test!()).toContain("5 ferramenta(s)");
    await after.remove!.run(new Script([]));
    expect((await server("painel"))!.missing).toEqual(["PAINEL_URL", "PAINEL_TOKEN"]);
  });

  it("Enter mantém o que já havia, e a chave guardada vale mais que a escrita na definição", async () => {
    declare({ a: { command: process.execPath, args: [FAKE], env: { TOKEN: "antigo-antigo", MODE: "leitura" } } });
    await (await connection("a")).configure!.run(new Script(["novo-novo-novo", ""]));
    expect((await server("a"))!.env).toEqual({ TOKEN: "novo-novo-novo", MODE: "leitura" });
  });

  it("dois servidores com a mesma variável guardam valores separados", async () => {
    declare({ dev: { command: "x", env: { K: "${K}" } }, prod: { command: "x", env: { K: "${K}" } } });
    await saveKeys("dev", { K: "um" });
    await saveKeys("prod", { K: "dois" });
    expect([(await server("dev"))!.env.K, (await server("prod"))!.env.K]).toEqual(["um", "dois"]);
  });

  it("servidor que não abre só guarda se a pessoa quiser", async () => {
    declare({ a: { command: "programa-que-nao-existe", env: { K: "${K}" } } });
    const step = (await connection("a")).nextStep({ state: "setup", detail: "" })!;
    await step.run(new Script(["valor"], false));
    expect((await server("a"))!.missing).toEqual(["K"]);
    await step.run(new Script(["valor"]));
    expect((await server("a"))!.missing).toEqual([]);
  });

  it("servidor remoto: chave recusada pede a chave; sem chave, pede o login", async () => {
    const http = createServer((_, res) => void res.writeHead(401).end());
    await new Promise<void>((ok) => http.listen(0, "127.0.0.1", ok));
    const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    declare({ fixo: { url, headers: { Authorization: "Bearer ${K}" } }, conta: { url } });
    await saveKeys("fixo", { K: "errada-errada" });
    const stepOf = async (name: string) => {
      const it = await connection(name);
      return it.nextStep(await it.check())?.label;
    };
    expect([await stepOf("fixo"), await stepOf("conta")]).toEqual(["informar as chaves", "entrar na conta"]);
    http.close();
  });
});

describe("servidor novo", () => {
  it("guarda a definição com o nome da chave, nunca com o valor, e sai por inteiro", async () => {
    await addServer(dir).run(new Script(["notas", COMMAND, "NOTAS_TOKEN", "chave-das-notas"]));
    const saved = await readFile(ownServersPath(), "utf8");
    expect(saved).toContain("${NOTAS_TOKEN}");
    expect(saved).not.toContain("chave-das-notas");
    expect((await server("notas"))!.env).toEqual({ NOTAS_TOKEN: "chave-das-notas" });
    await (await connection("notas")).remove!.run(new Script([]));
    expect(await server("notas")).toBeUndefined();
    expect(await readFile(CONFIG_PATH, "utf8")).not.toContain("chave-das-notas");
  });

  it("recusa nome repetido, chave no comando e endereço sem https", async () => {
    declare({ a: { command: "x" } });
    const add = (...answers: string[]) => addServer(dir).run(new Script(answers));
    await expect(add("a")).rejects.toThrow("já existe");
    await expect(add("b c")).rejects.toThrow("use só letras");
    await expect(add("b", `x --token ghp_${"a".repeat(36)}`)).rejects.toThrow("há uma chave aí");
    await expect(add("b", "http://acme.test/mcp")).rejects.toThrow("https");
    await expect(add("b", "x", "K=valor")).rejects.toThrow("só o nome");
    await add("");
    expect(await server("b")).toBeUndefined();
  });

  it("separa o comando respeitando aspas", () => {
    expect(splitCommand(`npx -y "pacote com espaço" 'b c' d`)).toEqual(["npx", "-y", "pacote com espaço", "b c", "d"]);
  });
});

it("a central troca só a conexão do servidor que mudou", () => {
  const def = (name: string, key: string) => resolveServer(name, { command: "x", env: { K: "${K}" } }, "t", {}, "", { K: key });
  const pool = new McpPool([def("a", "1"), def("b", "1")]);
  const dropped: string[] = [];
  pool.drop = (name) => void dropped.push(name);
  pool.replace([def("a", "1"), def("b", "2"), def("c", "1")]);
  expect(dropped).toEqual(["b"]);
  expect(pool.defs).toHaveLength(3);
});

describe("ferramentas na tela de conexões", () => {
  const fake = (id: string, group: Connection["group"]): Connection => ({ id, label: id, group, check: async () => ({ state: "ok", detail: "" }), nextStep: () => undefined });
  const base = () => updateRow(initialConnectState([fake("claude", "agent")]), "claude", { health: { state: "ok", detail: "" } });

  it("entram sem prender o resumo nem tirar o cursor do lugar, e saem quando removidas", () => {
    const state = withTools(base(), [fake("mcp:servidor-de-nome-longo", "tools")]);
    expect(state.selected).toBe(0);
    expect(isBusy(state)).toBe(true);
    const out = renderConnect({ ...state, add: { label: "novo servidor MCP", run: async () => {} } }, 0, { width: 100, height: 40 });
    expect(out).toContain("FERRAMENTAS (MCP)");
    expect(out).not.toContain("verificando as conexões");
    expect(out).toContain("n: novo servidor MCP");
    expect(withTools({ ...state, selected: 1 }, []).selected).toBe(0);
  });

  it("n só age onde há como adicionar", () => {
    const add = { label: "novo", run: async () => {} };
    expect(applyConnectKey({ ...base(), add }, "n").intent).toEqual({ type: "step", step: add });
    expect(applyConnectKey(base(), "n").intent).toBeUndefined();
  });
});
