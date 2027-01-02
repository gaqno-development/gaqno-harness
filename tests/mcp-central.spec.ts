import { createHash } from "node:crypto";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it } from "vitest";
import { claudeGatewayConfig, McpGateway, McpPool, onlyCentral, probe, type McpServerDef } from "../src/mcp.js";
import { openHub } from "../src/mcp-hub.js";
import { relay } from "../src/mcp-relay.js";
import { accessToken, login, logout, tokensPath, hasLogin, signIn } from "../src/mcp-oauth.js";

let dir: string;
let http: Server | undefined;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "central-"));
  process.env.HARNESS_MCP_TOKENS = join(dir, "x", "tokens.json");
});
afterEach(() => {
  delete process.env.HARNESS_MCP_TOKENS;
  http?.closeAllConnections();
  http?.close();
  http = undefined;
});
const def = (p: Partial<McpServerDef>): McpServerDef => ({ name: "s", source: "t", args: [], env: {}, headers: {}, missing: [], vars: [], ...p });

async function counted(name: string): Promise<{ server: McpServerDef; opened: () => Promise<number> }> {
  const log = join(dir, `${name}.log`);
  await writeFile(log, "");
  const code = `require("fs").appendFileSync(${JSON.stringify(log)},"x");require("readline").createInterface({input:process.stdin}).on("line",l=>{const m=JSON.parse(l);if(m.id===undefined)return;const r=m.method==="tools/list"?{tools:[{name:"ler",annotations:{readOnlyHint:true}},{name:"apagar"}]}:m.method==="tools/call"?{content:[{type:"text",text:m.params.name+":"+m.params.arguments.q}]}:{};setTimeout(()=>console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:r})),5)}).on("close",()=>process.exit(0))`;
  return { server: def({ name, command: process.execPath, args: ["-e", code] }), opened: async () => (await readFile(log, "utf8")).length };
}

function agent(path: string, allow: string[]) {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = relay(path, allow, input, output);
  let text = "";
  output.on("data", (d) => (text += d));
  const ask = async (id: number, method: string, params: object = {}) => {
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    for (let i = 0; i < 1000; i++) {
      const hit = text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === id);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("sem resposta");
  };
  return { ask, end: () => (input.end(), done) };
}

it("vários agentes dividem uma conexão, cada um só com o que foi liberado", async () => {
  const { server, opened } = await counted("banco");
  const pool = new McpPool([server]);
  const hub = await openHub(pool, join(dir, "c.sock"));
  expect((await stat(hub.path)).mode & 0o777).toBe(0o600);
  const [a, b] = [agent(hub.path, ["banco"]), agent(hub.path, ["banco", "banco/apagar"])];
  const names = async (x: typeof a) => (await x.ask(1, "tools/list")).result.tools.map((t: { name: string }) => t.name);
  expect(await Promise.all([names(a), names(b)])).toEqual([["banco__ler"], ["banco__ler", "banco__apagar"]]);
  const [ra, rb, denied] = await Promise.all([a.ask(2, "tools/call", { name: "banco__ler", arguments: { q: "A" } }), b.ask(2, "tools/call", { name: "banco__apagar", arguments: { q: "B" } }), a.ask(3, "tools/call", { name: "banco__apagar", arguments: { q: "A" } })]);
  expect([ra.result.content[0].text, rb.result.content[0].text]).toEqual(["ler:A", "apagar:B"]);
  expect(denied.result.isError).toBe(true);
  expect(await a.end()).toBe(true);
  expect((await b.ask(4, "tools/call", { name: "banco__ler", arguments: { q: "C" } })).result.content[0].text).toBe("ler:C");
  expect(await opened()).toBe(1);
  pool.drop("banco");
  expect((await b.ask(5, "tools/list")).result.tools).toHaveLength(2);
  expect(await opened()).toBe(2);
  await b.end();
  hub.close();
  pool.close();
});

it("servidor sem uso é desligado; central fora do ar avisa quem chama", async () => {
  const { server } = await counted("ocioso");
  const pool = new McpPool([server], 30);
  const client = await pool.client("ocioso");
  await new Promise((r) => setTimeout(r, 150));
  expect(client.closed).toBe(true);
  pool.close();
  expect(await relay(join(dir, "nada.sock"), ["x"], new PassThrough(), new PassThrough())).toBe(false);
});

async function remote() {
  const state = { valid: "", refresh: "", challenge: "", redirect: "", grants: [] as string[], n: 0 };
  http = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const base = `http://127.0.0.1:${(http!.address() as { port: number }).port}`;
    const json = (value: object, code = 200, headers = {}) => void res.writeHead(code, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(value));
    const url = new URL(req.url!, base);
    if (url.pathname === "/pr") return json({ resource: `${base}/mcp`, authorization_servers: [`${base}/t`], scopes_supported: ["ler"] });
    if (url.pathname === "/.well-known/oauth-authorization-server/t") return json({ authorization_endpoint: `${base}/auth`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/reg`, code_challenge_methods_supported: ["S256"] });
    if (url.pathname === "/reg") return (state.redirect = JSON.parse(body).redirect_uris[0]), json({ client_id: "c1" }, 201);
    if (url.pathname === "/token") {
      const form = new URLSearchParams(body);
      state.grants.push(form.get("grant_type")!);
      const ok = form.get("grant_type") === "refresh_token" ? form.get("refresh_token") === state.refresh : form.get("code") === "cod" && createHash("sha256").update(form.get("code_verifier")!).digest("base64url") === state.challenge;
      if (!ok) return json({ error: "invalid_grant" }, 400);
      state.n++;
      return json({ access_token: (state.valid = `segredo-${state.n}`), refresh_token: (state.refresh = `renova-${state.n}`), expires_in: 3600 });
    }
    if (req.headers.authorization !== `Bearer ${state.valid}` || !state.valid) return json({}, 401, { "WWW-Authenticate": `Bearer resource_metadata="${base}/pr"` });
    const msg = JSON.parse(body);
    if (msg.id === undefined) return void res.writeHead(202).end();
    json({ jsonrpc: "2.0", id: msg.id, result: msg.method === "tools/list" ? { tools: [{ name: "t" }] } : {} });
  });
  await new Promise<void>((ok) => http!.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`;
  const browser = (page: string) => {
    const q = new URL(page).searchParams;
    expect([q.get("code_challenge_method"), q.get("scope"), q.get("redirect_uri")]).toEqual(["S256", "ler", state.redirect]);
    state.challenge = q.get("code_challenge")!;
    void fetch(`${state.redirect}?code=falso&state=errado`).then((r) => (expect(r.status).toBe(404), fetch(`${state.redirect}?code=cod&state=${q.get("state")}`)));
  };
  return { url, state, browser };
}

it("login no navegador conecta, o token renova sozinho e sair apaga", async () => {
  const { url, state, browser } = await remote();
  const server = def({ url });
  expect((await probe(server)).state).toBe("auth");
  await login(url, browser);
  expect(await probe(server)).toMatchObject({ state: "ok", tools: [{ name: "t" }] });
  expect((await stat(tokensPath())).mode & 0o777).toBe(0o600);
  state.valid = "revogado";
  const old = (await accessToken(url))!;
  expect(new Set(await Promise.all([accessToken(url, old), accessToken(url, old)]))).toEqual(new Set(["segredo-2"]));
  expect(state.grants).toEqual(["authorization_code", "refresh_token"]);
  state.valid = "x";
  state.refresh = "y";
  const status = await probe(server);
  expect(status.state).toBe("auth");
  expect(JSON.stringify(status)).not.toContain("segredo");
  await logout(url);
  expect(await accessToken(url)).toBeUndefined();
});

it("com cliente próprio, entra sem registrar outro e leva os escopos e a chave dele", async () => {
  const { url, state } = await remote();
  const client = { clientId: "meu-cliente", clientSecret: "minha-chave-secreta", scopes: ["a", "b"], params: { access_type: "offline" } };
  await signIn({ name: "x", url, missing: [], oauth: client }, (page) => {
    const q = new URL(page).searchParams;
    expect([q.get("client_id"), q.get("scope"), q.get("access_type")]).toEqual(["meu-cliente", "a b", "offline"]);
    expect(page).not.toContain("minha-chave-secreta");
    state.challenge = q.get("code_challenge")!;
    void fetch(`${q.get("redirect_uri")}?code=cod&state=${q.get("state")}`);
  });
  expect(state.redirect).toBeFalsy();
  expect(await hasLogin(url)).toBe(true);
  await logout(url);
  expect(await hasLogin(url)).toBe(false);
  await expect(signIn({ name: "x", url, missing: ["ID"] }, () => {})).rejects.toThrow("informe ID");
  await expect(signIn({ name: "x", missing: [] }, () => {})).rejects.toThrow("não tem login");
});

it("login recusado, abandonado ou sem https não grava nada", async () => {
  const { url, state } = await remote();
  await expect(login(url, (page) => void fetch(`${state.redirect}?error=access_denied&state=${new URL(page).searchParams.get("state")}`))).rejects.toThrow("negado");
  await expect(login(url, () => {}, { timeoutMs: 50 })).rejects.toThrow("a tempo");
  await expect(login("http://exemplo.invalid/mcp", () => {})).rejects.toThrow("https");
  expect(await accessToken(url)).toBeUndefined();
});

it("soCentral desliga os servidores do próprio CLI, mesmo para quem não declarou nenhum", async () => {
  expect(await onlyCentral(dir)).toBe(false);
  await writeFile(join(dir, "mcp.json"), `{"soCentral":true}`);
  expect(await onlyCentral(dir)).toBe(true);
  expect(claudeGatewayConfig()).toBe(`{"mcpServers":{}}`);
});

it("o agente só começa com as ferramentas prontas, e um servidor travado não segura a partida", async () => {
  const { server, opened } = await counted("banco");
  const stuck = def({ name: "travado", command: process.execPath, args: ["-e", "setInterval(()=>{},1000)"] });
  const pool = new McpPool([server, stuck]);
  await new McpGateway(pool, ["banco"]).ready();
  expect(await opened()).toBe(1);
  const started = Date.now();
  await new McpGateway(pool, ["travado"]).ready(50);
  expect(Date.now() - started).toBeLessThan(2_000);
  pool.close();
});
