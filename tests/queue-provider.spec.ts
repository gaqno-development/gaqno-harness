import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAgents } from "../src/agents.js";
import { unavailable } from "../src/dispatchable.js";
import { getProvider } from "../src/providers.js";
import { Scheduler, type Job, type Settled } from "../src/scheduler.js";
import type { RunRecord } from "../src/types.js";

/** Um Ollama de mentira numa porta livre, com a lista de modelos trocável e que pode cair. */
async function fakeOllama(models: string[]) {
  const state = { models };
  const server: Server = createServer((req, res) => {
    if (req.url === "/api/tags") return void res.end(JSON.stringify({ models: state.models.map((name) => ({ name })) }));
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  let closed = false;
  const close = () => (closed ? Promise.resolve() : ((closed = true), new Promise<void>((ok) => server.close(() => ok()))));
  return { host: `http://127.0.0.1:${port}`, state, close };
}

const rec = (job: Job): RunRecord => ({ id: job.id, agent: job.action.agent, provider: "fake", mode: "dispatch", task: job.action.task, startedAt: new Date().toISOString(), durationMs: 1, exitCode: 0, output: "feito", status: "done" });

let base: string;
let stop: (() => Promise<void>) | undefined;
const savedModel = process.env.OLLAMA_MODEL;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "queue-provider-"));
  const harness = join(base, "harness");
  mkdirSync(join(harness, "agents"), { recursive: true });
  mkdirSync(join(base, "runs"));
  // "ocupado" mexe na máquina e segura a única vaga; "local" conversa pelo Ollama; "revisor" vem depois do local.
  writeFileSync(join(harness, "agents", "ocupado.md"), "---\nname: ocupado\nprovider: claude-code\n---\nOcupa a vaga.\n");
  writeFileSync(join(harness, "agents", "local.md"), "---\nname: local\nprovider: ollama\n---\nVocê é o agente local.\n");
  writeFileSync(join(harness, "agents", "revisor.md"), "---\nname: revisor\nprovider: claude-code\n---\nRevisa.\n");
  vi.stubEnv("HOME", base);
  vi.stubEnv("HARNESS_DIR", harness);
  vi.stubEnv("HARNESS_RUNS_DIR", join(base, "runs"));
  delete process.env.OLLAMA_MODEL;
});

afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.unstubAllEnvs();
  if (savedModel !== undefined) process.env.OLLAMA_MODEL = savedModel;
  rmSync(base, { recursive: true, force: true });
});

/** O escalonador como o createTeam monta: uma vaga, e `gone` lendo os agentes do HARNESS_DIR. */
function team() {
  const ran: string[] = [];
  const events: Settled[] = [];
  const finish = new Map<string, () => void>();
  const scheduler = new Scheduler({
    max: 1,
    cwd: base,
    run: (job, _context, onStart) =>
      new Promise((resolve) => {
        ran.push(job.action.agent);
        finish.set(job.id, () => resolve(rec(job)));
        onStart();
      }),
    onSettled: (e) => events.push(e),
    gone: async ({ action }) => unavailable((await loadAgents(join(process.env.HARNESS_DIR!, "agents"))).find((a) => a.name === action.agent), getProvider),
  });
  const add = (id: string, agent: string, after?: string[]) => scheduler.add([{ action: { id, agent, epic: "KAN-1", task: `tarefa ${id}`, after }, writes: true, dir: join(base, id) }])[0];
  const end = async (id: string) => {
    finish.get(id)!();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { scheduler, ran, events, add, end };
}

describe("fila x provider do agente", () => {
  it("(a) com o Ollama no ar e com modelo, o despacho que esperava roda quando a vaga abre", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    vi.stubEnv("OLLAMA_HOST", ollama.host);
    const t = team();
    await t.add("a", "ocupado");
    expect(await t.add("b", "local")).toMatch(/espera vaga/);
    await t.scheduler.sweep();
    expect(t.scheduler.waiting().map((w) => w.id)).toEqual(["b"]);
    await t.end("a");
    expect(t.ran).toEqual(["ocupado", "local"]);
    expect(t.events.filter((e) => e.error)).toEqual([]);
  }, 30_000);

  it("(b) o Ollama fica sem modelo enquanto o despacho espera: sai da fila como falha, com o motivo, e não roda", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    vi.stubEnv("OLLAMA_HOST", ollama.host);
    const t = team();
    await t.add("a", "ocupado");
    await t.add("b", "local");
    ollama.state.models = [];
    await t.scheduler.sweep();
    expect(t.scheduler.waiting()).toEqual([]);
    const gone = t.events.find((e) => e.job.id === "b")!;
    expect(gone.job.state).toBe("failed");
    expect(gone.record).toBeUndefined();
    expect(gone.error).toMatch(/^local está fora: Ollama em .* não tem nenhum modelo/);
    await t.end("a");
    expect(t.ran).toEqual(["ocupado"]);
  }, 30_000);

  it("(b) o Ollama cai enquanto o despacho espera: sai da fila e o motivo diz que ele está fora do ar", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    vi.stubEnv("OLLAMA_HOST", ollama.host);
    const t = team();
    await t.add("a", "ocupado");
    await t.add("b", "local");
    await ollama.close();
    await t.scheduler.sweep();
    expect(t.scheduler.waiting()).toEqual([]);
    expect(t.events.find((e) => e.job.id === "b")?.error).toMatch(/^local está fora: Ollama fora do ar em /);
    await t.end("a");
    expect(t.ran).toEqual(["ocupado"]);
  }, 30_000);

  it("(c) quem tem depois= do despacho que saiu não começa, e o aviso diz quem caiu junto", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    vi.stubEnv("OLLAMA_HOST", ollama.host);
    const t = team();
    await t.add("a", "ocupado");
    await t.add("b", "local");
    expect(await t.add("c", "revisor", ["b"])).toMatch(/espera local \(b\)/);
    ollama.state.models = [];
    await t.scheduler.sweep();
    expect(t.scheduler.waiting()).toEqual([]);
    const gone = t.events.find((e) => e.job.id === "b")!;
    expect(gone.dropped.map((j) => j.id)).toEqual(["c"]);
    expect(gone.dropped[0].state).toBe("dropped");
    // O revisor não tem evento próprio: como na falha comum, ele aparece no aviso de quem caiu.
    expect(t.events.map((e) => e.job.id)).toEqual(["b"]);
    await t.end("a");
    expect(t.ran).toEqual(["ocupado"]);
  }, 30_000);
});
