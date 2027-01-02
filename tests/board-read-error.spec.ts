import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

describe("KAN-13: a TUI mostra o motivo do quadro que não foi lido", () => {
  it("a linha dos quadros traz o status, o site e o projeto", () => {
    const error = "projeto KAN: Jira em https://x.atlassian.net respondeu 401 em /rest/api/3/search/jql: negado";
    const screen = renderTui({ records: [], commits: [], epics: [], boards: [{ projeto: "KAN", nome: "Quadro", error }] }, initialTuiState(), Date.now(), 250, 30);
    expect(screen).toContain("não li Quadro: projeto KAN: Jira em https://x.atlassian.net respondeu 401");
  });
});
