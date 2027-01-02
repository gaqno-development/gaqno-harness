import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { activeEpicSource } from "../src/epic-source.js";
import { JiraRestTracker } from "../src/jira.js";
import { initialTuiState, renderTui } from "../src/tui.js";

const TOKEN = "tok-secreto-KAN13";
const AUTH = Buffer.from(`eu@x.y:${TOKEN}`).toString("base64");
const TSX = join(process.cwd(), "node_modules/.bin/tsx");
const CLI = join(process.cwd(), "src/cli.ts");

let server: Server;
let site: string;

beforeAll(async () => {
  // Responde com o status pedido no caminho /s401, /s404, e ecoa a credencial no corpo: ela não pode chegar à mensagem.
  server = createServer((req, res) => {
    const status = Number(/^\/s(\d{3})/.exec(req.url ?? "")?.[1] ?? 500);
    res.writeHead(status, { "Content-Type": "text/plain" }).end(`negado ${req.headers.authorization ?? ""} ${TOKEN}`);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

/** Roda `epics` como a pessoa roda, num HOME novo, com o Jira em `baseUrl`. */
async function epics(baseUrl: string): Promise<{ code: number; stderr: string }> {
  const home = await mkdtemp(join(tmpdir(), "harness-kan13-"));
  await writeFile(join(home, "boards.json"), JSON.stringify([{ projeto: "KAN", nome: "Quadro" }]));
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), HARNESS_DIR: home, HARNESS_RUNS_DIR: join(home, ".harness", "runs"), JIRA_BASE_URL: baseUrl, JIRA_EMAIL: "eu@x.y", JIRA_API_TOKEN: TOKEN, NO_COLOR: "1" };
  return new Promise((ok) => execFile(TSX, [CLI, "epics"], { cwd: home, env, timeout: 30_000 }, (err, _out, stderr) => ok({ code: err ? Number(err.code ?? 1) : 0, stderr })));
}

describe("KAN-13: leitura do quadro que falha no comando epics", () => {
  for (const status of [401, 404]) {
    it(`HTTP ${status}: mostra status, site e projeto, sem credencial, e sai com erro`, async () => {
      const { code, stderr } = await epics(`${site}/s${status}`);
      expect(stderr).toContain(`respondeu ${status}`);
      expect(stderr).toContain(`${site}/s${status}`);
      expect(stderr).toContain("projeto KAN");
      expect(stderr).not.toContain(TOKEN);
      expect(stderr).not.toContain(AUTH);
      expect(code).not.toBe(0);
    }, 40_000);
  }

  it("erro de rede: mostra a causa, o site e o projeto, sem credencial, e sai com erro", async () => {
    const closed = createServer();
    await new Promise<void>((ok) => closed.listen(0, "127.0.0.1", ok));
    const dead = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise<void>((ok) => closed.close(() => ok()));
    const { code, stderr } = await epics(dead);
    expect(stderr).toMatch(/não respondeu .*ECONNREFUSED/);
    expect(stderr).toContain(dead);
    expect(stderr).toContain("projeto KAN");
    expect(stderr).not.toContain(TOKEN);
    expect(stderr).not.toContain(AUTH);
    expect(code).not.toBe(0);
  }, 40_000);
});

// Token com caracteres que a URL codifica: o servidor pode ecoá-lo como %XX ou %xx.
const ODD = "tok/secreto+KAN13=ç";
const ODD_UP = encodeURIComponent(ODD);
const ODD_LOW = ODD_UP.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
// Caixa misturada, um %XX de cada jeito (ex.: %2f%2B).
let flip = false;
const ODD_MIX = ODD_UP.replace(/%[0-9A-F]{2}/g, (m) => ((flip = !flip) ? m.toLowerCase() : m));
const ODD_AUTH = Buffer.from(`eu@x.y:${ODD}`).toString("base64");
const JIRA = "https://x.atlassian.net";

describe("KAN-13: máscara da credencial codificada em URL", () => {
  it("token e auth codificados (%XX, %xx e caixa misturada) viram ***", async () => {
    const fetchFn = (async () => new Response(`negado ${ODD_UP} ${ODD_LOW} ${ODD_MIX} ${encodeURIComponent(ODD_AUTH)} ${ODD}`, { status: 401 })) as typeof fetch;
    const err = await new JiraRestTracker({ baseUrl: JIRA, email: "eu@x.y", token: ODD }, fetchFn).search("project = KAN").catch((e: Error) => e);
    const msg = (err as Error).message;
    expect(ODD_MIX).toContain("%2fsecreto%2B");
    expect(msg).toContain("negado *** *** *** *** ***");
    for (const secret of [ODD, ODD_UP, ODD_LOW, ODD_MIX, ODD_AUTH, encodeURIComponent(ODD_AUTH)]) expect(msg).not.toContain(secret);
  });
});

describe("KAN-13: a TUI mostra o motivo do quadro que não foi lido", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("pela leitura real do quadro: 401 com token codificado no corpo vira site, 401, projeto e ***", async () => {
    // Isolado da máquina: config explícita (CONFIG_PATH é fixado na importação) e nada de HARNESS_BOARD do shell.
    const home = await mkdtemp(join(tmpdir(), "harness-kan13-tui-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
    vi.stubEnv("HARNESS_BOARD", "");
    vi.stubEnv("JIRA_BASE_URL", JIRA);
    vi.stubEnv("JIRA_EMAIL", "eu@x.y");
    vi.stubEnv("JIRA_API_TOKEN", ODD);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`negado ${ODD_UP} ${ODD_LOW} ${ODD}`, { status: 401 })));
    // O mesmo caminho da TUI (cli.ts openEpics): a fonte ativa lê o boards.json.
    const source = await activeEpicSource({ board: { provider: "jira" } });
    const read = await source!.read(JSON.stringify([{ projeto: "KAN", nome: "Quadro" }]));
    const error = read.boards?.[0]?.error ?? "";
    const screen = renderTui({ records: [], commits: [], epics: read.epics, boards: read.boards }, initialTuiState(), Date.now(), 1000, 30);
    for (const shown of [error, screen]) {
      expect(shown).toContain(`projeto KAN: Jira em ${JIRA} respondeu 401`);
      expect(shown).toContain("***");
      for (const secret of [ODD, ODD_UP, ODD_LOW, ODD_AUTH]) expect(shown).not.toContain(secret);
    }
    expect(screen).toContain("não li Quadro: projeto KAN");
  });
});
