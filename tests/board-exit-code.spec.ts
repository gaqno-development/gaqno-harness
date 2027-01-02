import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TOKEN = "tok-secreto-PROJX-1";
const AUTH = Buffer.from(`acme@example.com:${TOKEN}`).toString("base64");
const TSX = join(process.cwd(), "node_modules/.bin/tsx");
const CLI = join(process.cwd(), "src/cli.ts");

let server: Server;
let site: string;
const homes: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url?.startsWith("/ok/")) return void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ issues: [] }));
    const status = Number(/^\/s(\d{3})/.exec(req.url ?? "")?.[1] ?? 500);
    res.writeHead(status, { "Content-Type": "text/plain" }).end(`negado ${req.headers.authorization ?? ""} ${TOKEN}`);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  await Promise.all(homes.map((h) => rm(h, { recursive: true, force: true })));
});

async function board(baseUrl: string): Promise<{ code: number; out: string }> {
  const home = await mkdtemp(join(tmpdir(), "harness-acme-"));
  homes.push(home);
  await writeFile(join(home, "boards.json"), JSON.stringify([{ projeto: "PROJX", nome: "Quadro" }]));
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), HARNESS_DIR: home, HARNESS_RUNS_DIR: join(home, ".harness", "runs"), HARNESS_BOARD: "", JIRA_BASE_URL: baseUrl, JIRA_EMAIL: "acme@example.com", JIRA_API_TOKEN: TOKEN, NO_COLOR: "1" };
  return new Promise((ok) =>
    execFile(TSX, [CLI, "board"], { cwd: home, env, timeout: 30_000 }, (err, stdout, stderr) => ok({ code: err ? Number(err.code ?? 1) : 0, out: `${stdout}\n${stderr}` })),
  );
}

const noSecret = (out: string) => {
  expect(out).not.toContain(TOKEN);
  expect(out).not.toContain(AUTH);
};

describe("PROJX-1: exit code do `board` quando a leitura do quadro falha", () => {
  for (const status of [401, 404, 500]) {
    it(`HTTP ${status}: sai com erro, diz o motivo e não mostra a credencial`, async () => {
      const { code, out } = await board(`${site}/s${status}`);
      expect(code).not.toBe(0);
      expect(out).toContain(`respondeu ${status}`);
      noSecret(out);
    }, 40_000);
  }

  it("erro de rede: sai com erro, sem credencial", async () => {
    const closed = createServer();
    await new Promise<void>((ok) => closed.listen(0, "127.0.0.1", ok));
    const dead = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise<void>((ok) => closed.close(() => ok()));
    const { code, out } = await board(dead);
    expect(code).not.toBe(0);
    expect(out).toContain("ECONNREFUSED");
    noSecret(out);
  }, 40_000);

  it("caminho feliz: quadro lido, sai com 0, sem credencial", async () => {
    const { code, out } = await board(`${site}/ok`);
    expect(code).toBe(0);
    expect(out).toContain("ÉPICOS");
    expect(out).not.toContain("não li");
    noSecret(out);
  }, 40_000);
});
