import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { grantedTools } from "../src/agent-tools.js";
import { loadAgent } from "../src/agents.js";
import { CONFIG_PATH } from "../src/config.js";
import { mcpConnections } from "../src/connections/mcp-servers.js";
import { pickAgents } from "../src/connections/server-users.js";
import type { Connection, Terminal } from "../src/connections/types.js";
import { discoverMcp, McpGateway } from "../src/mcp.js";
import { initialConnectState, updateRow } from "../src/tui/connect/state.js";
import { renderConnect } from "../src/tui/connect/view.js";

const FAKE = resolve("tests/fixtures/fake-mcp.mjs");
const SIZE = { width: 140, height: 40 };
let dir: string;

const agentFile = (name: string, extra = "") => writeFileSync(join(dir, "agents", `${name}.md`), `---\nname: ${name}\nprovider: claude-code\n${extra}---\noi`);
const server = async (): Promise<Connection> => (await mcpConnections(dir)).find(({ label }) => label === "painel")!;
const mcpOf = async (name: string) => (await loadAgent(join(dir, "agents"), name)).mcp;

function script(answers: string[], yes: boolean): Terminal & { said: string[] } {
  const said: string[] = [];
  return { said, say: (text) => void said.push(text), ask: async (question) => (said.push(question), answers.shift() ?? ""), askSecret: async () => answers.shift() ?? "", confirm: async () => yes, run: async () => 0 };
}

async function toolsOf(allow: string[]): Promise<number> {
  const gateway = new McpGateway(await discoverMcp({ harnessDir: dir, home: dir, env: {} }), allow);
  const tools = await gateway.tools();
  gateway.close();
  return tools.length;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "quem-usa-"));
  vi.stubEnv("HOME", dir);
  mkdirSync(join(dir, "agents"));
  agentFile("dev");
  agentFile("qa", "mcp: outro\n");
  agentFile("juiz", "ferramentas: nao\n");
  writeFileSync(join(dir, "mcp.json"), JSON.stringify({ mcpServers: { painel: { command: process.execPath, args: [FAKE] } } }));
  await rm(CONFIG_PATH, { force: true });
});

afterEach(() => vi.unstubAllEnvs());

describe("quem usa cada servidor MCP", () => {
  it("Enter liga o servidor para os agentes escolhidos, sem mexer no arquivo deles", async () => {
    const before = await server();
    const health = await before.check();
    expect(health.detail).toContain("nenhum agente usa ainda");
    const terminal = script(["1 qa"], false);
    await before.nextStep(health)!.run(terminal);
    expect(terminal.said.join("\n")).not.toContain("juiz");
    expect([await mcpOf("dev"), await mcpOf("qa"), await mcpOf("juiz")]).toEqual([["painel"], ["outro", "painel"], undefined]);
    const after = await server();
    const now = await after.check();
    expect(now).toMatchObject({ linked: true, detail: expect.stringContaining("usado por dev, qa") });
    expect(after.nextStep(now)).toBeUndefined();
  });

  it("só as de leitura, a menos que a pessoa libere as outras; desligar tira de todos", async () => {
    await (await server()).nextStep(await (await server()).check())!.run(script(["dev"], true));
    expect(await mcpOf("dev")).toEqual(["painel/*"]);
    const [reading, all] = [await toolsOf(["painel"]), await toolsOf(["painel/*"])];
    expect(reading).toBeLessThan(all);
    await (await server()).share!.run(script(["qa"], false));
    expect([await mcpOf("dev"), await mcpOf("qa")]).toEqual([undefined, ["outro", "painel"]]);
    await (await server()).remove!.run(script([], true));
    expect(await grantedTools()).toEqual({});
  });

  it("todos, nenhum, número ou nome; o que não existe é recusado", () => {
    const names = ["dev", "qa"];
    expect([pickAgents("todos", names), pickAgents("nenhum", names), pickAgents("2, dev", names)]).toEqual([names, [], ["qa", "dev"]]);
    for (const wrong of ["3", "0", "ana"]) expect(() => pickAgents(wrong, names)).toThrow("não há agente");
  });

  it("depois do teste, a linha mostra conectado", async () => {
    const connection = await server();
    const ready = updateRow(initialConnectState([connection]), connection.id, { health: await connection.check() });
    expect(renderConnect(ready, 0, SIZE)).toContain("instalado");
    const tested = renderConnect(updateRow(ready, connection.id, { test: { state: "ok", detail: "respondeu" } }), 0, SIZE);
    expect(tested).toContain("conectado");
    expect(tested).toContain("Enter: ligar para os agentes");
  });
});
