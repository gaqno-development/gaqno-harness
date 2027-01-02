import type { McpServerDef, OauthClient } from "./mcp.js";
import { learnSecrets } from "./secrets.js";
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { configDir } from "./org.js";
import { dirname, join } from "node:path";
import { replaceFile } from "./record-file.js";

interface Saved {
  clientId: string;
  clientSecret?: string;
  tokenEndpoint: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
}

export const tokensPath = (): string => process.env.HARNESS_MCP_TOKENS ?? join(configDir(), "mcp-tokens.json");
const HTTP_TIMEOUT_MS = 20_000;

const load = async (): Promise<Record<string, Saved>> => {
  try {
    const all = JSON.parse(await readFile(tokensPath(), "utf8")) as Record<string, Saved>;
    for (const s of Object.values(all)) learnSecrets(s.accessToken, s.refreshToken, s.clientSecret);
    return all;
  } catch {
    return {};
  }
};

async function store(url: string, value: Saved | undefined): Promise<void> {
  const all = await load();
  learnSecrets(value?.accessToken, value?.refreshToken, value?.clientSecret);
  if (value) all[url] = value;
  else delete all[url];
  await mkdir(dirname(tokensPath()), { recursive: true, mode: 0o700 });
  replaceFile(tokensPath(), JSON.stringify(all, null, 2), 0o600);
  await chmod(tokensPath(), 0o600);
}

function safeUrl(text: string, what: string): string {
  const url = new URL(text);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) throw new Error(`${what} não usa https`);
  return url.href;
}

const getJson = async (url: string): Promise<Record<string, unknown> | undefined> => {
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) }).catch(() => undefined);
  return res?.ok ? ((await res.json().catch(() => undefined)) as Record<string, unknown> | undefined) : undefined;
};

interface AuthServer {
  authorize: string;
  token: string;
  register?: string;
  resource: string;
  scope?: string;
}

export async function discoverAuth(serverUrl: string): Promise<AuthServer> {
  const url = new URL(safeUrl(serverUrl, "o servidor"));
  const refused = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }), signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  const challenge = refused.headers.get("www-authenticate") ?? "";
  await refused.body?.cancel();
  const param = (name: string) => new RegExp(`${name}="([^"]+)"`).exec(challenge)?.[1];
  const path = url.pathname.replace(/\/$/, "");
  const hinted = param("resource_metadata");
  const resource =
    (hinted && (await getJson(safeUrl(hinted, "o endereço de login")))) || (await getJson(`${url.origin}/.well-known/oauth-protected-resource${path}`)) || (await getJson(`${url.origin}/.well-known/oauth-protected-resource`)) || {};
  const issuer = new URL(safeUrl((resource.authorization_servers as string[] | undefined)?.[0] ?? url.origin, "o servidor de login"));
  const tenant = issuer.pathname.replace(/\/$/, "");
  const meta =
    (await getJson(`${issuer.origin}/.well-known/oauth-authorization-server${tenant}`)) || (await getJson(`${issuer.origin}/.well-known/openid-configuration${tenant}`)) || (await getJson(`${issuer.origin}${tenant}/.well-known/openid-configuration`));
  if (!meta?.authorization_endpoint || !meta.token_endpoint) throw new Error("o servidor não informou como fazer login");
  const methods = meta.code_challenge_methods_supported as string[] | undefined;
  if (methods && !methods.includes("S256")) throw new Error("o login deste servidor não aceita PKCE S256");
  return {
    authorize: safeUrl(String(meta.authorization_endpoint), "a página de login"),
    token: safeUrl(String(meta.token_endpoint), "a troca de token"),
    register: meta.registration_endpoint ? safeUrl(String(meta.registration_endpoint), "o registro") : undefined,
    resource: String(resource.resource ?? url.href),
    scope: param("scope") ?? (resource.scopes_supported as string[] | undefined)?.join(" "),
  };
}

async function exchange(endpoint: string, client: Pick<Saved, "clientId" | "clientSecret">, body: Record<string, string>): Promise<Saved> {
  const form = new URLSearchParams({ ...body, client_id: client.clientId, ...(client.clientSecret ? { client_secret: client.clientSecret } : {}) });
  const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: form, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  const reply = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !reply.access_token) throw new LoginRefused(`o login foi recusado (${/^[\w-]{1,60}$/.test(reply.error ?? "") ? reply.error : res.status})`);
  return { ...client, tokenEndpoint: endpoint, accessToken: reply.access_token, refreshToken: reply.refresh_token ?? body.refresh_token, expiresAt: reply.expires_in ? Date.now() + reply.expires_in * 1000 : undefined };
}
class LoginRefused extends Error {}

const refreshing = new Map<string, Promise<string | undefined>>();

export async function accessToken(url: string, refused?: string): Promise<string | undefined> {
  const saved = (await load())[url];
  if (!saved) return undefined;
  const fresh = saved.accessToken !== refused && (!saved.expiresAt || saved.expiresAt - Date.now() > 60_000);
  if (fresh) return saved.accessToken;
  if (!saved.refreshToken) return undefined;
  const running =
    refreshing.get(url) ??
    exchange(saved.tokenEndpoint, { clientId: saved.clientId, clientSecret: saved.clientSecret }, { grant_type: "refresh_token", refresh_token: saved.refreshToken })
      .then(async (next) => (await store(url, next), next.accessToken))
      .catch(async (err) => {
        if (!(err instanceof LoginRefused)) throw new Error("não consegui renovar o login: sem conexão");
        const now = (await load())[url];
        return now && now.accessToken !== saved.accessToken ? now.accessToken : undefined;
      })
      .finally(() => refreshing.delete(url));
  refreshing.set(url, running);
  return running;
}

export const logout = (url: string): Promise<void> => store(url, undefined);
export const hasLogin = async (url: string): Promise<boolean> => Boolean((await load())[url]);

export async function signIn({ name, url, missing, oauth }: Pick<McpServerDef, "name" | "url" | "missing" | "oauth">, open: (url: string) => void): Promise<void> {
  if (!url) throw new Error(`${name} roda nesta máquina e não tem login`);
  if (missing.length) throw new Error(`antes do login, informe ${missing.join(", ")} em /connect`);
  await login(url, open, { client: oauth });
}

async function registerClient(endpoint: string | undefined, redirect: string): Promise<Pick<Saved, "clientId" | "clientSecret">> {
  if (!endpoint) throw new Error("este servidor exige um cliente cadastrado à mão; o login automático não vale para ele");
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ client_name: "gaqno-harness", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  const client = (await res.json().catch(() => ({}))) as { client_id?: string; client_secret?: string };
  if (!res.ok || !client.client_id) throw new Error(`o servidor não aceitou o registro do harness (${res.status})`);
  return { clientId: client.client_id, clientSecret: client.client_secret };
}

export async function login(serverUrl: string, open: (url: string) => void, { client: own, timeoutMs = 5 * 60_000 }: { client?: OauthClient; timeoutMs?: number } = {}): Promise<void> {
  const auth = await discoverAuth(serverUrl);
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  let finish!: (code: string) => void;
  let fail!: (err: Error) => void;
  const answer = new Promise<string>((ok, no) => ((finish = ok), (fail = no)));
  answer.catch(() => {});
  const server = createServer((req, res) => {
    const back = new URL(req.url ?? "/", "http://127.0.0.1");
    if (back.pathname !== "/callback" || back.searchParams.get("state") !== state) return void res.writeHead(404).end();
    const code = back.searchParams.get("code");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset="utf-8"><title>Harness</title><p style="font:18px sans-serif;margin:3em">${code ? "Login feito. Pode voltar ao terminal." : "O login não foi concluído. Volte ao terminal."}</p>`);
    if (code) finish(code);
    else fail(new Error("o login foi negado no navegador"));
  });
  await new Promise<void>((ok, no) => server.once("error", no).listen(0, "127.0.0.1", ok));
  const timer = setTimeout(() => fail(new Error("o login não foi concluído a tempo")), timeoutMs);
  try {
    const redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`;
    const client = own ? { clientId: own.clientId, clientSecret: own.clientSecret } : await registerClient(auth.register, redirect);
    const scope = own?.scopes.join(" ") ?? auth.scope;
    const page = new URL(auth.authorize);
    const query = { response_type: "code", client_id: client.clientId, redirect_uri: redirect, state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", resource: auth.resource, ...(scope ? { scope } : {}), ...own?.params };
    for (const [k, v] of Object.entries(query)) page.searchParams.set(k, v);
    open(page.href);
    const code = await answer;
    await store(serverUrl, await exchange(auth.token, client, { grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier, resource: auth.resource }));
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}
