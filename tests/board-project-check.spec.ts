import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectJira } from "../src/connections/board.js";
import type { Terminal } from "../src/connections/types.js";

const token = "tok/en+SEGREDO=1";
const email = "acme@example.com";
const site = "https://acme.atlassian.net";
const auth = Buffer.from(`${email}:${token}`).toString("base64");
const lowerHex = (s: string) => encodeURIComponent(s).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
const leaks = [token, auth, encodeURIComponent(token), encodeURIComponent(auth), lowerHex(token), lowerHex(auth)];

let dir: string;
let configPath: string;
let savedEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  savedEnv = { ...process.env };
  dir = mkdtempSync(join(tmpdir(), "harness-kan14-"));
  configPath = join(dir, "config.json");
  vi.stubEnv("HOME", dir).stubEnv("XDG_CONFIG_HOME", dir).stubEnv("HARNESS_DIR", dir).stubEnv("HARNESS_BOARD", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  rmSync(dir, { recursive: true, force: true });
});

const ALL_PERMISSIONS = ["BROWSE_PROJECTS", "CREATE_ISSUES", "TRANSITION_ISSUES", "ADD_COMMENTS"];
const grant = (missing: string[] = []) => () => new Response(JSON.stringify({ permissions: Object.fromEntries(ALL_PERMISSIONS.map((key) => [key, { key, havePermission: !missing.includes(key) }])) }));

function fakeJira(project: (url: string) => Response | Promise<Response>, permissions: (url: string) => Response | Promise<Response> = grant()) {
  const seen: { url: string; auth?: string }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
    if (String(url).endsWith("/rest/api/3/myself")) return new Response(JSON.stringify({ displayName: "Pessoa" }));
    if (String(url).includes("/rest/api/3/mypermissions")) return permissions(String(url));
    if (String(url).includes("/rest/api/3/project/search")) return new Response(JSON.stringify({ values: [{ key: "AB C", name: "Com espaço" }] }));
    return project(String(url));
  }) as typeof fetch;
  return { fn, seen };
}

const terminal = (): Terminal => {
  const answers = [site, email, token, "1"];
  const next = async () => answers.shift() ?? "";
  return { say: () => {}, ask: next, askSecret: next, confirm: async () => true, run: async () => 0 };
};

const connect = (fetchFn: typeof fetch) => connectJira(terminal(), undefined, fetchFn, configPath);

describe("gravar a conexão do Jira confere as permissões da conta no projeto", () => {
  const projectOk = () => new Response(JSON.stringify({ key: "AB C" }));

  it("falta CREATE_ISSUES: não grava e diz qual permissão falta", async () => {
    const { fn } = fakeJira(projectOk, grant(["CREATE_ISSUES"]));
    const err = (await connect(fn).catch((e: Error) => e)) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("CREATE_ISSUES");
    expect(err.message).not.toContain("BROWSE_PROJECTS");
    expect(err.message).toContain("AB C");
    expect(existsSync(configPath)).toBe(false);
  });

  it("mypermissions responde 403 com o token no corpo: não grava e a causa não leva token nem auth", async () => {
    const { fn } = fakeJira(projectOk, () => new Response(`negado ${leaks.join(" ")}`, { status: 403 }));
    const err = (await connect(fn).catch((e: Error) => e)) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("respondeu 403");
    for (const leak of leaks) expect(err.message).not.toContain(leak);
    expect(existsSync(configPath)).toBe(false);
  });

  it("rede falha em mypermissions: não grava e mostra a causa sem a credencial", async () => {
    const { fn } = fakeJira(projectOk, () => Promise.reject(new TypeError("fetch failed", { cause: new Error(`ECONNRESET ${token}`) })));
    const err = (await connect(fn).catch((e: Error) => e)) as Error;
    expect(err.message).toContain("sem resposta");
    for (const leak of leaks) expect(err.message).not.toContain(leak);
    expect(existsSync(configPath)).toBe(false);
  });

  it("as 4 permissões: grava, consultando mypermissions com a chave codificada e a mesma auth", async () => {
    const { fn, seen } = fakeJira(projectOk);
    await connect(fn);
    expect(JSON.parse(readFileSync(configPath, "utf8")).jira).toMatchObject({ project: "AB C" });
    const check = seen.find((s) => s.url.includes("/rest/api/3/mypermissions"));
    expect(check).toEqual({ url: `${site}/rest/api/3/mypermissions?projectKey=AB%20C&permissions=${ALL_PERMISSIONS.join(",")}`, auth: `Basic ${auth}` });
  });
});

describe("gravar a conexão do Jira confere o projeto no site", () => {
  it("200: grava a conexão com o projeto, conferido no mesmo site, com a mesma auth e a chave codificada", async () => {
    const { fn, seen } = fakeJira(() => new Response(JSON.stringify({ key: "AB C" })));
    await connect(fn);
    expect(JSON.parse(readFileSync(configPath, "utf8"))).toMatchObject({ jira: { baseUrl: site, email, project: "AB C" }, board: { provider: "jira" } });
    const check = seen.find((s) => s.url.includes("/rest/api/3/project/AB"));
    expect(check).toEqual({ url: `${site}/rest/api/3/project/AB%20C`, auth: `Basic ${auth}` });
  });

  it("404: não grava e diz que o projeto não existe ou não está visível no site", async () => {
    const { fn } = fakeJira(() => new Response("{}", { status: 404 }));
    await expect(connect(fn)).rejects.toThrow(`projeto AB C não existe ou não está visível em ${site}`);
    expect(existsSync(configPath)).toBe(false);
  });

  it.each([401, 403])("%i: não grava e a causa não leva token nem auth, nem codificados", async (status) => {
    const { fn } = fakeJira(() => new Response(`negado ${leaks.join(" ")}`, { status }));
    const err = (await connect(fn).catch((e: Error) => e)) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain(`respondeu ${status}`);
    expect(err.message).toContain(site);
    for (const leak of leaks) expect(err.message).not.toContain(leak);
    expect(existsSync(configPath)).toBe(false);
  });

  it("rede falha: não grava e mostra a causa sem a credencial", async () => {
    const { fn } = fakeJira(() => Promise.reject(new TypeError("fetch failed", { cause: new Error(`ECONNRESET ${token} ${encodeURIComponent(auth)}`) })));
    const err = (await connect(fn).catch((e: Error) => e)) as Error;
    expect(err.message).toContain("sem resposta");
    expect(err.message).toContain("ECONNRESET");
    for (const leak of leaks) expect(err.message).not.toContain(leak);
    expect(existsSync(configPath)).toBe(false);
  });

  it("sem projeto escolhido: grava como antes, sem conferir projeto", async () => {
    const { fn, seen } = fakeJira(() => new Response("{}", { status: 500 }));
    const answers = [site, email, token, ""];
    const next = async () => answers.shift() ?? "";
    await connectJira({ say: () => {}, ask: next, askSecret: next, confirm: async () => true, run: async () => 0 }, undefined, fn, configPath);
    expect(JSON.parse(readFileSync(configPath, "utf8")).jira).toMatchObject({ baseUrl: site, email });
    expect(seen.some((s) => /\/project\/(?!search)/.test(s.url))).toBe(false);
  });
});

it("trocar de site esquece a organização das PRs; manter o site, não", async () => {
  const { loadConfig, saveConfig } = await import("../src/config.js");
  const current = { baseUrl: "https://antigo.atlassian.net", email: "a@b.c", apiToken: "token-antigo" };
  const fetchFn = (async (url: string) => new Response(JSON.stringify(url.includes("/project/search") ? { values: [] } : { displayName: "Pessoa" }))) as unknown as typeof fetch;
  const connectTo = async (site: string) => {
    await saveConfig({ jira: current, org: "antiga" }, configPath);
    const answers = [site];
    const next = async () => answers.shift() ?? "";
    await connectJira({ say: () => {}, ask: next, askSecret: next, confirm: async () => true, run: async () => 0 }, current, fetchFn, configPath);
    return (await loadConfig(configPath)).org;
  };
  expect(await connectTo("")).toBe("antiga");
  expect(await connectTo("https://novo.atlassian.net")).toBeUndefined();
});
