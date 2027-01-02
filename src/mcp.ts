import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { EVERYTHING } from "./agent-tools.js";
import { setTimeout as sleep } from "node:timers/promises";
import { withoutClaudeSession } from "./mcp-bridge.js";
import { accessToken } from "./mcp-oauth.js";
import { CATALOG_SOURCE, MCP_CATALOG } from "./mcp-catalog.js";
import { ownServers, savedKeys } from "./mcp-own.js";
import { isPublicName, learnNamed, learnSecrets } from "./secrets.js";
import { allPlugins } from "./institution.js";

export interface OauthClient {
  clientId: string;
  clientSecret: string;
  scopes: string[];
  params?: Record<string, string>;
}

export interface McpServerDef {
  name: string;
  source: string;
  keyring: string;
  help?: string;
  oauth?: OauthClient;
  command?: string;
  args: string[];
  env: Record<string, string>;
  url?: string;
  headers: Record<string, string>;
  missing: string[];
  vars: string[];
  fields: string[];
  withKeys(keys: Record<string, string>): McpServerDef;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
}

export interface McpResult {
  content?: { type: string; text?: string }[];
  isError?: boolean;
}

export type McpState = "checking" | "ok" | "missing" | "auth" | "failed";
export interface McpStatus {
  name: string;
  source: string;
  kind: "local" | "http";
  state: McpState;
  detail: string;
  tools: { name: string; readOnly: boolean }[];
  ms?: number;
}

export const OWN_SOURCE = "você, pelo /connect";

export type RawServer = { type?: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>; keyring?: string; help?: string; oauth?: OauthClient };
interface HarnessMcpFile {
  mcpServers?: Record<string, RawServer>;
  usarClaudeCode?: boolean;
  soCentral?: boolean;
}

export const onlyCentral = async (harnessDir: string): Promise<boolean> => Boolean((await readJson<HarnessMcpFile>(join(harnessDir, "mcp.json")))?.soCentral);

const readJson = async <T>(path: string): Promise<T | undefined> => {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return undefined;
  }
};

export function resolveServer(name: string, raw: RawServer, source: string, env: NodeJS.ProcessEnv, root = "", keys: Record<string, string> = {}): McpServerDef {
  const missing = new Set<string>();
  const vars = new Set<string>();
  const fields = new Set<string>();
  const fill = (text: string): string =>
    text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, key: string, fallback?: string) => {
      if (key === "CLAUDE_PLUGIN_ROOT") return root;
      vars.add(key);
      fields.add(key);
      const value = keys[key] || env[key] || fallback;
      if (value === undefined) missing.add(key);
      return value ?? "";
    });
  const fillOrReplace = (key: string, text: string): string => {
    if (text.includes("${")) return fill(text);
    fields.add(key);
    return keys[key] || text;
  };
  const fillAll = (map: Record<string, string> = {}) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, fillOrReplace(k, String(v))]));
  const def = {
    name,
    source,
    keyring: raw.keyring ?? name,
    help: raw.help,
    oauth: raw.oauth && { ...raw.oauth, clientId: fill(raw.oauth.clientId), clientSecret: fill(raw.oauth.clientSecret) },
    command: raw.command && fill(raw.command),
    args: (raw.args ?? []).map(fill),
    env: fillAll(raw.env),
    url: raw.url && fill(raw.url),
    headers: fillAll(raw.headers),
    missing: [...missing],
    vars: [...vars],
    fields: [...fields],
    withKeys: (other: Record<string, string>) => resolveServer(name, raw, source, env, root, other),
  };
  learnNamed(def.env);
  learnSecrets(...Object.entries(keys).filter(([key]) => !isPublicName(key)).map(([, value]) => value));
  for (const [k, v] of Object.entries(def.headers)) if (/auth|key|token|secret/i.test(k)) learnSecrets(v.replace(/^\w+ /, ""));
  return def;
}

export async function discoverMcp(opts: { harnessDir: string; env?: NodeJS.ProcessEnv; home?: string }): Promise<McpServerDef[]> {
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const keys = await savedKeys();
  const found = new Map<string, McpServerDef>();
  const add = (servers: Record<string, RawServer> | undefined, source: string, root?: string) => {
    for (const [name, raw] of Object.entries(servers ?? {})) if (!found.has(name) && (raw?.command || raw?.url)) found.set(name, resolveServer(name, withoutClaudeSession(raw), source, env, root, keys[raw.keyring ?? name]));
  };
  const plugins: { source: string; root: string; servers: Record<string, RawServer> }[] = [];
  for (const plugin of await allPlugins(join(home, ".claude"))) {
    if (!plugin.enabled || !plugin.components.mcp) continue;
    const file = await readJson<{ mcpServers?: Record<string, RawServer> } & Record<string, RawServer>>(join(plugin.dir, ".mcp.json"));
    if (file) plugins.push({ source: `${plugin.name}${plugin.marketplace ? `@${plugin.marketplace}` : ""}`, root: plugin.dir, servers: file.mcpServers ?? file });
  }
  const own = await readJson<HarnessMcpFile>(join(opts.harnessDir, "mcp.json"));
  add(await ownServers(), OWN_SOURCE);
  add(own?.mcpServers, "harness");
  if (own?.usarClaudeCode) {
    const mine = (await readJson<{ mcpServers?: Record<string, RawServer> }>(join(home, ".claude.json")))?.mcpServers ?? {};
    for (const [name, raw] of Object.entries(mine)) {
      const base = plugins.find((p) => p.servers[name]?.command && Object.keys(p.servers[name].env ?? {}).every((k) => raw.env?.[k]));
      if (base && raw.command) add({ [name]: { ...base.servers[name], env: raw.env } }, `${base.source}, com a credencial do Claude Code`, base.root);
      else add({ [name]: raw }, "Claude Code");
    }
  }
  for (const p of plugins) add(p.servers, p.source, p.root);
  add(MCP_CATALOG, CATALOG_SOURCE);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export class McpAuthError extends Error {}
class McpSessionExpired extends Error {}

const PROTOCOL = "2025-06-18";
const START_TIMEOUT_MS = 90_000;
const CALL_TIMEOUT_MS = 60_000;

const alive = new Set<ChildProcessWithoutNullStreams>();
process.on("exit", () => alive.forEach((c) => c.kill("SIGTERM")));

export function redact(text: string, def: Pick<McpServerDef, "env" | "headers">): string {
  const secrets = [...Object.values(def.env), ...Object.values(def.headers)].filter((v) => v.length >= 6).sort((a, b) => b.length - a.length);
  return secrets.reduce((out, s) => out.split(s).join("***"), text).replace(/(:\/\/[^:/@\s]+:)[^@\s]+@/g, "$1***@");
}

export class McpClient {
  private next = 1;
  private readonly waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>();
  private child?: ChildProcessWithoutNullStreams;
  private session?: string;
  private stderr = "";
  private toolList?: McpTool[];
  private ready = false;
  closed = false;

  private constructor(readonly def: McpServerDef) {}

  static async connect(def: McpServerDef, timeoutMs = START_TIMEOUT_MS): Promise<McpClient> {
    if (def.missing.length) throw new Error(`faltam as variáveis ${def.missing.join(", ")}`);
    const client = new McpClient(def);
    try {
      if (def.command) client.start();
      await client.request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "gaqno-harness", version: "1" } }, timeoutMs);
      client.ready = true;
      await client.send({ jsonrpc: "2.0", method: "notifications/initialized" }, timeoutMs);
      return client;
    } catch (err) {
      client.close();
      throw err;
    }
  }

  async tools(): Promise<McpTool[]> {
    if (this.toolList) return this.toolList;
    const all: McpTool[] = [];
    let cursor: string | undefined;
    do {
      const page = (await this.request("tools/list", cursor ? { cursor } : {}, START_TIMEOUT_MS)) as { tools?: McpTool[]; nextCursor?: string };
      all.push(...(page.tools ?? []));
      cursor = page.nextCursor;
    } while (cursor);
    return (this.toolList = all);
  }

  call(name: string, args: Record<string, unknown>): Promise<McpResult> {
    return this.request("tools/call", { name, arguments: args }, CALL_TIMEOUT_MS) as Promise<McpResult>;
  }

  close(): void {
    this.closed = true;
    const { child } = this;
    if (!child) return;
    child.stdin.end();
    setTimeout(() => child.kill("SIGTERM"), this.ready ? 1_500 : 20_000).unref();
  }

  private start(): void {
    const child = spawn(this.def.command!, this.def.args, { env: { ...process.env, ...this.def.env }, stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    alive.add(child);
    const fail = (message: string) => {
      this.closed = true;
      alive.delete(child);
      for (const { no } of this.waiting.values()) no(new Error(redact(message, this.def)));
      this.waiting.clear();
    };
    child.stdin.on("error", () => {});
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => (this.stderr = (this.stderr + d).slice(-2_000)));
    child.on("error", (err) => fail((err as NodeJS.ErrnoException).code === "ENOENT" ? `o programa ${this.def.command} não está instalado` : err.message));
    child.on("close", (code) => fail(`o servidor encerrou (código ${code ?? "?"})${this.stderr.trim() ? `: ${this.stderr.trim().split("\n").at(-1)}` : ""}`));
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        this.receive(JSON.parse(line));
      } catch {
      }
    });
  }

  private receive(msg: { id?: number; method?: string; result?: unknown; error?: { message?: string } }): void {
    if (msg.method) {
      if (msg.id !== undefined) void this.send({ jsonrpc: "2.0", id: msg.id, ...(msg.method === "ping" ? { result: {} } : { error: { code: -32601, message: "não suportado" } }) }, 5_000).catch(() => {});
      return;
    }
    const wait = this.waiting.get(msg.id!);
    if (!wait) return;
    this.waiting.delete(msg.id!);
    if (msg.error) wait.no(new Error(redact(msg.error.message ?? "erro sem mensagem", this.def)));
    else wait.ok(msg.result);
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`sem resposta em ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.waiting.set(id, { ok: (v) => (clearTimeout(timer), resolve(v)), no: (e) => (clearTimeout(timer), reject(e)) });
      this.send({ jsonrpc: "2.0", id, method, params }, timeoutMs).catch((err: Error) => {
        this.waiting.delete(id);
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  private post(msg: object, timeoutMs: number, token: string | undefined): Promise<Response> {
    return fetch(this.def.url!, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": PROTOCOL, ...(this.session ? { "Mcp-Session-Id": this.session } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...this.def.headers },
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((err: Error) => {
      throw new Error(redact(`sem conexão: ${err.message}`, this.def));
    });
  }

  private async send(msg: object, timeoutMs: number): Promise<void> {
    if (this.closed) throw new Error("o servidor não está mais conectado");
    if (this.child) return void this.child.stdin.write(`${JSON.stringify(msg)}\n`);
    const token = this.def.headers.Authorization ? undefined : await accessToken(this.def.url!);
    let res = await this.post(msg, timeoutMs, token);
    if (res.status === 401 && token) {
      const renewed = await accessToken(this.def.url!, token);
      if (renewed) res = await this.post(msg, timeoutMs, renewed);
    }
    if (res.status === 401 || res.status === 403) throw new McpAuthError("o servidor pede login");
    if (res.status === 404 && this.session) {
      this.closed = true;
      throw new McpSessionExpired("a sessão com o servidor expirou");
    }
    if (!res.ok) throw new Error(`o servidor respondeu ${res.status}`);
    this.session = res.headers.get("mcp-session-id") ?? this.session;
    const body = await res.text();
    if (!body.trim()) return;
    const messages = res.headers.get("content-type")?.includes("event-stream")
      ? body.split(/\r?\n\r?\n/).map((event) => event.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n")).filter(Boolean)
      : [body];
    for (const m of messages) this.receive(JSON.parse(m));
  }
}

export async function probe(def: McpServerDef, timeoutMs = START_TIMEOUT_MS, pool?: McpPool): Promise<McpStatus> {
  const base = { name: def.name, source: def.source, kind: def.url ? ("http" as const) : ("local" as const), tools: [] };
  if (def.missing.length) return { ...base, state: "missing", detail: `defina ${def.missing.join(", ")}` };
  const started = Date.now();
  let client: McpClient | undefined;
  try {
    client = pool ? await pool.client(def.name) : await McpClient.connect(def, timeoutMs);
    const tools = (await client.tools()).map((t) => ({ name: t.name, readOnly: isReadOnly(t) }));
    return { ...base, state: "ok", detail: "conectado", tools, ms: Date.now() - started };
  } catch (err) {
    return { ...base, state: err instanceof McpAuthError ? "auth" : "failed", detail: (err as Error).message };
  } finally {
    if (!pool) client?.close();
  }
}

export async function probeAll(defs: McpServerDef[], onUpdate: (all: McpStatus[]) => void = () => {}, limit = 3, pool?: McpPool): Promise<McpStatus[]> {
  const all: McpStatus[] = defs.map((d) => ({ name: d.name, source: d.source, kind: d.url ? "http" : "local", state: "checking", detail: "verificando…", tools: [] }));
  onUpdate([...all]);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, defs.length) }, async () => {
      while (next < defs.length) {
        const i = next++;
        all[i] = await probe(defs[i], undefined, pool);
        onUpdate([...all]);
      }
    }),
  );
  return all;
}

export const isReadOnly = (tool: McpTool): boolean => tool.annotations?.readOnlyHint === true;

export function allowedTool(allow: string[], server: string, tool: McpTool): boolean {
  return allow.includes(`${server}/${tool.name}`) || allow.includes(`${server}/${EVERYTHING}`) || (allow.includes(server) && isReadOnly(tool));
}

export interface GatewayTool {
  id: string;
  server: string;
  tool: McpTool;
}

const IDLE_MS = 15 * 60_000;
const READY_MS = 45_000;

export class McpPool {
  private readonly clients = new Map<string, Promise<McpClient>>();
  private readonly used = new Map<string, number>();
  private readonly sweep: NodeJS.Timeout;

  constructor(public defs: McpServerDef[], idleMs = IDLE_MS) {
    this.sweep = setInterval(() => {
      for (const [name, at] of this.used) if (Date.now() - at > idleMs) this.drop(name);
    }, Math.min(idleMs, 60_000));
    this.sweep.unref();
  }

  replace(defs: McpServerDef[]): void {
    const shape = (def?: McpServerDef) => JSON.stringify(def);
    for (const { name } of this.defs) if (shape(this.defs.find((d) => d.name === name)) !== shape(defs.find((d) => d.name === name))) this.drop(name);
    this.defs = defs;
  }

  drop(server: string): void {
    this.clients.get(server)?.then((c) => c.close(), () => {});
    this.clients.delete(server);
    this.used.delete(server);
  }

  client(server: string): Promise<McpClient> {
    const def = this.defs.find((d) => d.name === server);
    if (!def) return Promise.reject(new Error(`o servidor MCP ${server} não está declarado nesta máquina`));
    const open = this.clients.get(server) ?? McpClient.connect(def);
    this.clients.set(server, open);
    this.used.set(server, Date.now());
    open.catch(() => this.clients.get(server) === open && this.clients.delete(server));
    return open.then((c) => {
      if (!c.closed) return c;
      if (this.clients.get(server) === open) this.clients.delete(server);
      return this.client(server);
    });
  }

  close(): void {
    clearInterval(this.sweep);
    for (const name of [...this.clients.keys()]) this.drop(name);
  }
}

export class McpGateway {
  readonly failures: string[] = [];
  private readonly pool: McpPool;
  private readonly own: boolean;

  constructor(servers: McpServerDef[] | McpPool, private readonly allow: string[]) {
    this.own = Array.isArray(servers);
    this.pool = Array.isArray(servers) ? new McpPool(servers) : servers;
  }

  client(server: string): Promise<McpClient> {
    return this.pool.client(server);
  }

  async tools(): Promise<GatewayTool[]> {
    this.failures.length = 0;
    const servers = [...new Set(this.allow.map((a) => a.split("/")[0]))];
    const lists = await Promise.all(
      servers.map(async (server) => {
        try {
          const tools = await (await this.client(server)).tools();
          return tools.filter((t) => allowedTool(this.allow, server, t)).map((tool) => ({ id: `${server}__${tool.name}`.replace(/[^\w-]/g, "_"), server, tool }));
        } catch (err) {
          this.failures.push(`${server}: ${(err as Error).message}`);
          return [];
        }
      }),
    );
    return lists.flat();
  }

  async ready(limitMs = READY_MS): Promise<void> {
    const limit = new AbortController();
    await Promise.race([this.tools(), sleep(limitMs, undefined, { signal: limit.signal, ref: false })]);
    limit.abort();
  }

  async call(id: string, args: Record<string, unknown>): Promise<McpResult> {
    const hit = (await this.tools()).find((t) => t.id === id);
    if (!hit) return { isError: true, content: [{ type: "text", text: `A ferramenta ${id} não está liberada para este agente.` }] };
    const run = async () => (await this.client(hit.server)).call(hit.tool.name, args);
    return run().catch((err) => {
      if (err instanceof McpSessionExpired) return run();
      throw err;
    });
  }

  close(): void {
    if (this.own) this.pool.close();
  }
}

export const resultText = (r: McpResult): string => (r.content ?? []).map((c) => c.text ?? `[${c.type}]`).join("\n");

export interface GatewayCommand {
  command: string;
  args: string[];
  vars: string[];
}

export interface McpAccess {
  gateway?: GatewayCommand;
  only?: boolean;
  open: () => McpGateway;
}

export function codexGatewayArgs(gw: GatewayCommand): string[] {
  const set = (key: string, value: unknown) => ["-c", `mcp_servers.harness.${key}=${JSON.stringify(value)}`];
  return [...set("command", gw.command), ...set("args", gw.args), ...set("env_vars", gw.vars), ...set("required", true), ...set("startup_timeout_sec", 120), ...set("tool_timeout_sec", 90), ...set("default_tools_approval_mode", "approve")];
}

export function opencodeConfig(access?: Pick<McpAccess, "gateway" | "only">): string {
  const gw = access?.gateway;
  const rule = (action: string, effect: string) => ({ action, resource: "*", effect });
  return JSON.stringify({
    ...(access?.only ? { permissions: [rule("*_*", "deny"), rule("external_directory", "allow"), ...(gw ? [rule("harness_*", "allow")] : [])] } : {}),
    ...(gw ? { mcp: { servers: { harness: { type: "local", command: [gw.command, ...gw.args], timeout: { startup: 120_000, execution: 90_000 } } } } } : {}),
  });
}

export const claudeGatewayConfig = (gw?: GatewayCommand): string => JSON.stringify({ mcpServers: gw ? { harness: { command: gw.command, args: gw.args } } : {} });

export async function serveGateway(gateway: McpGateway, input: NodeJS.ReadableStream | AsyncIterable<string> = process.stdin, write: (line: string) => void = (l) => void process.stdout.write(l)): Promise<void> {
  const reply = (id: unknown, body: object) => write(`${JSON.stringify({ jsonrpc: "2.0", id, ...body })}\n`);
  const handle = async (msg: { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string } }) => {
    if (msg.id === undefined) return;
    try {
      if (msg.method === "initialize") return reply(msg.id, { result: { protocolVersion: msg.params?.protocolVersion ?? PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: "gaqno-harness", version: "1" } } });
      if (msg.method === "ping") return reply(msg.id, { result: {} });
      if (msg.method === "tools/list") {
        const tools = await gateway.tools();
        for (const f of gateway.failures) console.error(`[harness] mcp ${f}`);
        return reply(msg.id, { result: { tools: tools.map(({ id, server, tool }) => ({ ...tool, name: id, description: `[${server}] ${tool.description ?? ""}` })) } });
      }
      if (msg.method === "tools/call") return reply(msg.id, { result: await gateway.call(msg.params?.name ?? "", msg.params?.arguments ?? {}) });
      reply(msg.id, { error: { code: -32601, message: `método ${msg.method} não suportado` } });
    } catch (err) {
      reply(msg.id, { error: { code: -32000, message: (err as Error).message } });
    }
  };
  const pending = new Set<Promise<void>>();
  for await (const line of "read" in input ? createInterface({ input }) : input) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    const work: Promise<void> = handle(msg).finally(() => pending.delete(work));
    pending.add(work);
  }
  await Promise.all(pending);
  gateway.close();
}

const STATE_LABEL: Record<McpState, string> = { checking: "… verificando", ok: "✓ conectado", missing: "○ falta configurar", auth: "! pede login", failed: "✗ falhou" };
export const mcpStateLabel = (s: McpState): string => STATE_LABEL[s];

export function renderMcp(all: McpStatus[]): string {
  if (!all.length) return "Nenhum servidor MCP declarado: adicione um pelo connect, com a tecla n.";
  return all.map((s) => `${STATE_LABEL[s.state].padEnd(20)} ${s.name.padEnd(18)} ${s.state === "ok" ? `${s.tools.length} ferramentas, ${s.tools.filter((t) => t.readOnly).length} só de leitura · ${((s.ms ?? 0) / 1000).toFixed(1)}s` : s.detail} · ${s.source}`).join("\n");
}
