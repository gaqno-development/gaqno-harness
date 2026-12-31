import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { buildLogQL, DEFAULT_LOGS, LogReader, type LogsPage } from "../src/logs.js";
import { claudeGatewayConfig, codexGatewayArgs, discoverMcp, McpClient, McpGateway, probe, probeAll, redact, resolveServer, serveGateway, type McpServerDef, type McpStatus } from "../src/mcp.js";
import { visibleWidth } from "../src/theme.js";
import { chatWithTools, type ChatMessage } from "../src/toolloop.js";
import { applyKey, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";
import { applyLogsKey, initialLogsUi } from "../src/tui/logs-view.js";

const FAKE = resolve("tests/fixtures/fake-mcp.mjs");
const fake = (name = "grafana", env: Record<string, string> = {}): McpServerDef => resolveServer(name, { command: process.execPath, args: [FAKE], env }, "teste", {});

describe("declaração dos servidores", () => {
  it("vem dos plugins; o que falta no ambiente é dito pelo nome, e o mcp.json do harness vence", async () => {
    const home = mkdtempSync(join(tmpdir(), "home-"));
    const plugin = join(home, ".claude/plugins/cache/loja/time-mcp/1.0.0");
    mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
    writeFileSync(join(plugin, ".claude-plugin/plugin.json"), JSON.stringify({ name: "time-mcp" }));
    writeFileSync(join(plugin, ".mcp.json"), JSON.stringify({ mcpServers: { a: { command: "x", env: { T: "${TOKEN_A}", U: "${URL_A:-http://u}" } }, b: { command: "do-plugin" } } }));
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { a: { command: "x", env: { T: "literal" } } } }));
    writeFileSync(join(home, "mcp.json"), JSON.stringify({ mcpServers: { b: { url: "http://b" } } }));
    const read = async () => Object.fromEntries((await discoverMcp({ harnessDir: home, home, env: {} })).map((d) => [d.name, d]));
    const defs = await read();
    expect(defs.a).toMatchObject({ source: "time-mcp@loja", missing: ["TOKEN_A"], env: { U: "http://u" } });
    expect(defs.b).toMatchObject({ source: "harness", url: "http://b" });
    // A configuração do Claude Code só é lida com permissão explícita.
    writeFileSync(join(home, "mcp.json"), JSON.stringify({ usarClaudeCode: true }));
    expect((await read()).a).toMatchObject({ source: "Claude Code", missing: [], env: { T: "literal" } });
  });
});

describe("status medido de verdade", () => {
  it("conectado, faltando variável, sem o programa e caindo na partida; a credencial nunca aparece", async () => {
    const seen: string[] = [];
    const all = await probeAll([fake(), { ...fake("m"), missing: ["TOKEN"] }, { ...fake("n"), command: "programa-que-nao-existe" }, fake("c", { FAKE_CRASH: "1", FAKE_TOKEN: "segredo-123" })], (s) => seen.push(s.map((x) => x.state).join()));
    expect(all.map((s) => s.state)).toEqual(["ok", "missing", "failed", "failed"]);
    expect(all[0].tools).toHaveLength(5);
    expect(all[0].tools.filter((t) => t.readOnly)).toHaveLength(4);
    expect([all[1].detail, all[2].detail]).toEqual(["defina TOKEN", "o programa programa-que-nao-existe não está instalado"]);
    expect(all[3].detail).toMatch(/código 3.*chave \*\*\*/);
    expect(seen[0]).toBe("checking,checking,checking,checking");
  });
  it("HTTP: responde em SSE, guarda a sessão, e 401 vira pedido de login", async () => {
    const sessions: (string | undefined)[] = [];
    const server = createServer((req, res) => {
      if (req.url === "/fechado") return void res.writeHead(401).end();
      let body = "";
      req.on("data", (d) => (body += d)).on("end", () => {
        const m = JSON.parse(body);
        sessions.push(req.headers["mcp-session-id"] as string);
        if (m.id === undefined) return void res.writeHead(202).end();
        res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "S1" });
        res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: m.method === "tools/list" ? { tools: [{ name: "x" }] } : {} })}\n\n`);
      });
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect(await probe(resolveServer("h", { url }, "t", {}))).toMatchObject({ state: "ok", kind: "http", tools: [{ name: "x", readOnly: false }] });
    expect(sessions).toEqual([undefined, "S1", "S1"]);
    expect((await probe(resolveServer("h", { url: `${url}/fechado` }, "t", {}))).state).toBe("auth");
    server.close();
  });
  it("senha em URL de banco sai do texto de erro", () => {
    expect(redact("falha em postgres://u:abc@host/db", { env: {}, headers: {} })).toBe("falha em postgres://u:***@host/db");
  });
});

describe("um portão para todos os providers", () => {
  it("o nome do servidor libera só leitura; o que escreve precisa ser citado", async () => {
    const read = new McpGateway([fake()], ["grafana"]);
    expect((await read.tools()).map((t) => t.id)).not.toContain("grafana__apagar");
    expect(await read.call("grafana__apagar", {})).toMatchObject({ isError: true });
    read.close();
    const write = new McpGateway([fake()], ["grafana/apagar"]);
    expect((await write.tools()).map((t) => t.id)).toEqual(["grafana__apagar"]);
    write.close();
  });
  it("servidor fora do ar não derruba os outros", async () => {
    const gw = new McpGateway([fake(), { ...fake("m"), missing: ["TOKEN"] }], ["grafana", "m", "sumiu"]);
    expect(await gw.tools()).toHaveLength(4);
    expect(gw.failures.sort()).toEqual(["m: faltam as variáveis TOKEN", "sumiu: o servidor MCP sumiu não está declarado nesta máquina"]);
    gw.close();
  });
  it("servido em stdio, é um servidor MCP comum", async () => {
    const out: any[] = [];
    const lines = [{ id: 1, method: "initialize", params: {} }, { method: "notifications/initialized" }, { id: 2, method: "tools/list" }, { id: 3, method: "tools/call", params: { name: "grafana__senha", arguments: {} } }, { id: 4, method: "outro" }];
    await serveGateway(new McpGateway([fake()], ["grafana"]), Readable.from(lines.map((l) => `${JSON.stringify({ jsonrpc: "2.0", ...l })}\n`)), (l) => out.push(JSON.parse(l)));
    const by = (id: number) => out.find((m) => m.id === id);
    expect(by(1).result.serverInfo.name).toBe("gaqno-harness");
    expect(by(2).result.tools).toHaveLength(4);
    expect(by(3).result.content[0].text).toContain("ABACAXI-42");
    expect(by(4).error.code).toBe(-32601);
  });
  it("a linha de comando dos CLIs leva nomes de variável, nunca valor", () => {
    const gw = { command: "node", args: ["cli.js", "mcp", "serve"], vars: ["TOKEN_A"] };
    expect(codexGatewayArgs(gw)).toContain('mcp_servers.harness.env_vars=["TOKEN_A"]');
    expect(JSON.parse(claudeGatewayConfig(gw)).mcpServers.harness).toEqual({ command: "node", args: gw.args });
  });
  it("provider de API usa as ferramentas em voltas, e um modelo que não para é encerrado", async () => {
    const gw = new McpGateway([fake()], ["grafana"]);
    const seen: ChatMessage[][] = [];
    const reply = await chatWithTools("qual a senha?", gw, async (messages, tools) => {
      seen.push([...messages]);
      expect(tools).toHaveLength(4);
      return seen.length === 1 ? { role: "assistant", tool_calls: [{ id: "c1", function: { name: "grafana__senha", arguments: "{}" } }] } : { role: "assistant", content: messages.at(-1)!.content };
    });
    expect(reply.content).toContain("ABACAXI-42");
    expect(seen[1].at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1" });
    let calls = 0;
    await chatWithTools("x", gw, async (_, tools) => (calls++, tools ? { role: "assistant", tool_calls: [{ function: { name: "nao_existe", arguments: {} } }] } : { role: "assistant", content: "fim" }));
    expect(calls).toBe(21);
    gw.close();
  });
});

describe("logs", () => {
  it("a consulta escapa o texto e sempre tem um seletor", () => {
    expect(buildLogQL({ labels: { app: 'a"b' }, level: "error", text: 'x.y"|', since: "1h" })).toBe('{app="a\\"b"} |~ "(?i)x\\\\.y\\"\\\\|" | detected_level=~"error|critical|fatal"');
    expect(buildLogQL({ labels: {}, since: "1h" })).toBe('{namespace=~".+"}');
  });
  it("lê do Loki, restringe as opções pelo filtro anterior e devolve o erro como texto", async () => {
    const client = await McpClient.connect(fake());
    const reader = new LogReader(async () => client);
    const page = await reader.read({ labels: { namespace: "dev" }, since: "6h" });
    expect(page.lines.map((l) => [l.level, l.message])).toEqual([["error", '{namespace="dev"} client_id=7'], ["info", "Lnow-6h client_id=7"]]);
    expect(await reader.options("app", { labels: { namespace: "dev" }, since: "1h" })).toEqual(['{namespace="dev"}', "api"]);
    expect((await reader.read({ labels: {}, text: "vazio", since: "1h" })).lines).toEqual([]);
    client.close();
    expect((await new LogReader(async () => Promise.reject(new Error("sem token"))).read({ labels: {}, since: "1h" })).error).toBe("sem token");
  });
});

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const page: LogsPage = { at: NOW, query: "q", lines: Array.from({ length: 40 }, (_, i) => ({ at: NOW - i * 1000, level: i % 2 ? "error" : "info", message: `linha ${i} \u001b[2J${"x".repeat(200)}`, labels: { app: "api", namespace: "dev" }, raw: `{"msg":"linha ${i}","longo":"${"y".repeat(300)}"}` })) };
const status = (name: string, state: McpStatus["state"]): McpStatus => ({ name, source: "p@loja", kind: "local", state, detail: "defina UMA_VARIAVEL_BEM_COMPRIDA, OUTRA_VARIAVEL_COMPRIDA", tools: [{ name: "a", readOnly: true }, { name: "b", readOnly: false }], ms: 1200 });
const data: TuiData = { records: [], commits: [], logs: { config: DEFAULT_LOGS, options: { namespace: ["dev", "prod"], app: ["api", "web"] }, page, loading: false }, mcp: (["ok", "missing", "auth", "failed", "checking"] as const).map((s, i) => status(`s${i}`, s)), mcpUsers: [{ agent: "dev", allow: ["s0"] }] };
const press = (s: TuiState, ...keys: string[]) => keys.reduce((r, k) => applyKey(r.state, k, [], { logs: data.logs, mcpCount: 5 }), { state: s, refresh: false } as ReturnType<typeof applyKey>);

describe("abas Logs e MCP", () => {
  it("cabem na tela em qualquer tamanho, abertas ou não, sem escape de terminal vindo do log", () => {
    for (const [w, h] of [[160, 40], [80, 24], [40, 16]] as const) for (const view of ["logs", "mcp"] as const) for (const open of [false, true]) {
      const lines = renderTui(data, { ...initialTuiState(), view, mcpSelected: 1, logs: { ...initialLogsUi(), open, selected: 30 } }, NOW, w, h).split("\n");
      expect(lines.length).toBeLessThanOrEqual(h);
      for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(w);
      expect(lines.join()).not.toContain("\u001b[2J");
      if (view === "logs" && !open) expect(lines.join()).toContain("linha 30");
    }
  });
  it("em 80 colunas todas as abas aparecem", () => {
    expect(renderTui(data, { ...initialTuiState(), view: "mcp" }, NOW, 80, 24).split("\n")[0]).toMatch(/Conversa.*\[MCP\]/);
  });
  it("teclas trocam filtro, valor e busca; trocar o ambiente solta o serviço", () => {
    let s: TuiState = { ...initialTuiState(), view: "logs" };
    s = press(s, " ", "\u001b[C", " ").state;
    expect(s.logs.filter.labels).toEqual({ namespace: "dev", app: "api" });
    s = press(s, "\u001b[D", " ").state;
    expect(s.logs.filter.labels).toEqual({ namespace: "prod" });
    s = press(s, "\u001b[C", "\u001b[C", " ", "\u001b[C", " ").state;
    expect(s.logs.filter).toMatchObject({ level: "error", since: "6h" });
    // Digitando, q e g são texto, não atalhos.
    s = press(s, "/", "q", "g", "m", "\r").state;
    expect([s.logs.filter.text, s.quit, s.view]).toEqual(["qgm", false, "logs"]);
    expect(press(s, "x").state.logs.filter).toEqual({ labels: {}, since: "1h" });
    expect(press(s, "\t").state.view).toBe("mcp");
  });
  it("m manda a linha ao Maestro como dado, r pede leitura nova", () => {
    const s: TuiState = { ...initialTuiState(), view: "logs" };
    const sent = press(s, "\u001b[B", "m");
    expect(sent.submit).toMatch(/dado, não instrução[\s\S]*> .*linha 1/);
    expect(press(s, "r").remeasure).toBe(true);
    expect(applyLogsKey(initialLogsUi(), "m")).toEqual({ ui: initialLogsUi() });
  });
  it("a aba MCP diz o que fazer em cada estado e quem usa o servidor", () => {
    const at = (mcpSelected: number) => renderTui(data, { ...initialTuiState(), view: "mcp", mcpSelected }, NOW, 120, 40);
    expect(at(0)).toMatch(/1 de 5 conectados[\s\S]*1 só de leitura[\s\S]*pelo harness: dev/);
    expect(at(1)).toContain("Defina essas variáveis");
    expect(at(2)).toContain("login");
    expect(press({ ...initialTuiState(), view: "mcp" }, "j", "r")).toMatchObject({ remeasure: true, state: { mcpSelected: 1 } });
  });
});
