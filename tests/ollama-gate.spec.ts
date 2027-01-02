import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseMaestroActions, runDispatches } from "../src/maestro.js";
import { Scheduler } from "../src/scheduler.js";

const ROOT = join(import.meta.dirname, "..");
const TSX = join(ROOT, "node_modules", ".bin", "tsx");
const CLI = join(ROOT, "src", "cli.ts");

/** Um Ollama de mentira numa porta livre: responde /api/tags com `models` e conta quem chamou /api/chat. */
async function fakeOllama(models: string[]): Promise<{ host: string; chats: number; close: () => Promise<void> }> {
  const state = { chats: 0 };
  const server: Server = createServer((req, res) => {
    if (req.url === "/api/tags") return void res.end(JSON.stringify({ models: models.map((name) => ({ name })) }));
    if (req.url === "/api/chat") {
      state.chats++;
      req.resume();
      return void req.on("end", () => res.end(JSON.stringify({ message: { role: "assistant", content: "feito" } })));
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  return {
    host: `http://127.0.0.1:${port}`,
    get chats() {
      return state.chats;
    },
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}

/** Uma porta que acabou de ser liberada: ninguém responde nela. */
async function deadHost(): Promise<string> {
  const server = createServer();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  await new Promise((ok) => server.close(ok));
  return `http://127.0.0.1:${port}`;
}

/** Pastas criadas por sandbox() nesta execução; o afterEach apaga só elas. */
const bases: string[] = [];

/** HOME, harness e runs temporários, com um agente "local" no Ollama. */
function sandbox() {
  const base = mkdtempSync(join(tmpdir(), "ollama-gate-"));
  bases.push(base);
  const harness = join(base, "harness");
  mkdirSync(join(harness, "agents"), { recursive: true });
  writeFileSync(join(harness, "agents", "local.md"), "---\nname: local\nprovider: ollama\n---\nVocê é o agente local.\n");
  const runs = join(base, "runs");
  mkdirSync(runs);
  return { base, harness, runs };
}

/** Roda `gaqno-harness dispatch local <tarefa>` de verdade, como o [[dispatch]] chama o execute. */
function dispatch(box: ReturnType<typeof sandbox>, host: string): Promise<{ code: number; stderr: string }> {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: box.base, XDG_CONFIG_HOME: join(box.base, ".config"), HARNESS_DIR: box.harness, HARNESS_RUNS_DIR: box.runs, OLLAMA_HOST: host, HARNESS_FALLBACK: "0" };
  return new Promise((ok) => {
    execFile(TSX, [CLI, "dispatch", "local", "diga oi"], { cwd: box.base, env, timeout: 60_000 }, (err, _stdout, stderr) => ok({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stderr }));
  });
}

const records = (runs: string) => readdirSync(runs).filter((f) => f.endsWith(".json"));

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

describe("despacho para o agente do Ollama", () => {
  it("com modelo baixado, o despacho sai", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    const box = sandbox();
    const { code, stderr } = await dispatch(box, ollama.host);
    expect(stderr).not.toContain("indisponível");
    expect(code).toBe(0);
    expect(ollama.chats).toBeGreaterThan(0);
    expect(records(box.runs)).toHaveLength(1);
  }, 60_000);

  it("sem nenhum modelo, não sai e o aviso diz que falta modelo", async () => {
    const ollama = await fakeOllama([]);
    stop = ollama.close;
    const box = sandbox();
    const { code, stderr } = await dispatch(box, ollama.host);
    expect(code).not.toBe(0);
    expect(stderr).toContain("Provider ollama indisponível");
    expect(stderr).toContain("não tem nenhum modelo");
    expect(ollama.chats).toBe(0);
    expect(records(box.runs)).toEqual([]);
  }, 60_000);

  it("com o Ollama fora do ar, não sai e o aviso diz que ele está fora", async () => {
    const box = sandbox();
    const { code, stderr } = await dispatch(box, await deadHost());
    expect(code).not.toBe(0);
    expect(stderr).toContain("Provider ollama indisponível");
    expect(stderr).toContain("Ollama fora do ar");
    expect(records(box.runs)).toEqual([]);
  }, 60_000);

  it("a linha [[dispatch]] que não saiu mostra o motivo no aviso e no registro", async () => {
    const ollama = await fakeOllama([]);
    stop = ollama.close;
    const box = sandbox();
    const settled: { error?: string }[] = [];
    const scheduler = new Scheduler({
      max: 1,
      cwd: box.base,
      // Como no createTeam: o trabalho roda pelo mesmo execute do comando dispatch.
      run: async () => {
        const { code, stderr } = await dispatch(box, ollama.host);
        if (code !== 0) throw new Error(stderr.replace(/^\[harness\] erro: /m, "").trim());
        return undefined;
      },
      onSettled: (event) => settled.push(event),
    });
    const actions = parseMaestroActions("[[dispatch: agente=local, epico=ABC-1, tarefa=diga oi]]");
    const lines = await runDispatches(actions, ["local"], (accepted) => scheduler.add(accepted.map((action) => ({ action, writes: false }))));
    expect(lines[0]).toMatch(/⚠ \*\*local\*\* no ABC-1 não começou: .*não tem nenhum modelo/);
    expect(settled[0].error).toContain("não tem nenhum modelo");
    expect(ollama.chats).toBe(0);
  }, 60_000);
});
