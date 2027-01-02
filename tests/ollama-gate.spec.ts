import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchable } from "../src/dispatchable.js";
import { parseMaestroActions, runDispatches } from "../src/maestro.js";
import { getProvider, ollamaProvider } from "../src/providers.js";
import { Scheduler } from "../src/scheduler.js";
import { continueRun } from "../src/tui/session-data.js";
import { blockedReason } from "../src/tui/session-model.js";
import type { AgentDef, RunRecord } from "../src/types.js";

const ROOT = join(import.meta.dirname, "..");
const TSX = join(ROOT, "node_modules", ".bin", "tsx");
const CLI = join(ROOT, "src", "cli.ts");

async function fakeOllama(models: string[]): Promise<{ host: string; chats: number; bodies: { messages: { role: string; content?: string }[] }[]; close: () => Promise<void> }> {
  const state = { chats: 0, bodies: [] as { messages: { role: string; content?: string }[] }[] };
  const server: Server = createServer((req, res) => {
    if (req.url === "/api/tags") return void res.end(JSON.stringify({ models: models.map((name) => ({ name })) }));
    if (req.url === "/api/chat") {
      state.chats++;
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      return void req.on("end", () => (state.bodies.push(JSON.parse(body)), res.end(JSON.stringify({ message: { role: "assistant", content: "feito" } }))));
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
    bodies: state.bodies,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}

async function deadHost(): Promise<string> {
  const server = createServer();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  await new Promise((ok) => server.close(ok));
  return `http://127.0.0.1:${port}`;
}

const bases: string[] = [];

function sandbox(model?: string) {
  const base = mkdtempSync(join(tmpdir(), "ollama-gate-"));
  bases.push(base);
  const harness = join(base, "harness");
  mkdirSync(join(harness, "agents"), { recursive: true });
  writeFileSync(join(harness, "agents", "local.md"), `---\nname: local\nprovider: ollama\n${model ? `model: ${model}\n` : ""}---\nVocê é o agente local.\n`);
  const runs = join(base, "runs");
  mkdirSync(runs);
  const config = join(base, ".config", "gaqno-harness");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "config.json"), "{}");
  return { base, harness, runs };
}

function cli(box: ReturnType<typeof sandbox>, host: string, cmd: "run" | "dispatch"): Promise<{ code: number; stderr: string }> {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: box.base, XDG_CONFIG_HOME: join(box.base, ".config"), HARNESS_DIR: box.harness, HARNESS_RUNS_DIR: box.runs, HARNESS_BOARD: "", OLLAMA_HOST: host, HARNESS_FALLBACK: "0" };
  return new Promise((ok) => {
    execFile(TSX, [CLI, cmd, "local", "diga oi"], { cwd: box.base, env, timeout: 60_000 }, (err, _stdout, stderr) => ok({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stderr }));
  });
}

const dispatch = (box: ReturnType<typeof sandbox>, host: string) => cli(box, host, "dispatch");
const run = (box: ReturnType<typeof sandbox>, host: string) => cli(box, host, "run");

const records = (runs: string) => readdirSync(runs).filter((f) => f.endsWith(".json"));

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

describe("rodar o agente do Ollama", () => {
  it("com modelo baixado, o run sai", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    const box = sandbox();
    const { code, stderr } = await run(box, ollama.host);
    expect(stderr).not.toContain("indisponível");
    expect(code).toBe(0);
    expect(ollama.chats).toBeGreaterThan(0);
    expect(records(box.runs)).toHaveLength(1);
  }, 60_000);

  it("sem nenhum modelo, não sai e o aviso diz que falta modelo", async () => {
    const ollama = await fakeOllama([]);
    stop = ollama.close;
    const box = sandbox();
    const { code, stderr } = await run(box, ollama.host);
    expect(code).not.toBe(0);
    expect(stderr).toContain("Provider ollama indisponível");
    expect(stderr).toContain("não tem nenhum modelo");
    expect(ollama.chats).toBe(0);
    expect(records(box.runs)).toEqual([]);
  }, 60_000);

  it("com o Ollama fora do ar, não sai e o aviso diz que ele está fora", async () => {
    const box = sandbox();
    const { code, stderr } = await run(box, await deadHost());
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
      run: async () => {
        const { code, stderr } = await run(box, ollama.host);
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

describe("despacho para o agente local", () => {
  it("despacho para o agente local é recusado com o motivo, sem run e sem chamar o Ollama", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    const box = sandbox();
    const { code, stderr } = await dispatch(box, ollama.host);
    expect(code).not.toBe(0);
    expect(stderr).toContain("despacho recusado");
    expect(stderr).toContain("local roda no ollama, que só conversa");
    expect(ollama.chats).toBe(0);
    expect(records(box.runs)).toEqual([]);
  }, 60_000);

  it("despacho recusado chega ao coordenador como aviso, inclusive o que espera outro com depois=", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    const box = sandbox();
    const settled: { error?: string }[] = [];
    const scheduler = new Scheduler({
      max: 2,
      cwd: box.base,
      run: async ({ action }) => {
        if (action.agent !== "local") return { id: "a", agent: "dev", provider: "claude-code", mode: "dispatch", task: action.task, startedAt: "2027-01-02T10:00:00.000Z", durationMs: 1, exitCode: 0, output: "pronto" } satisfies RunRecord;
        const { code, stderr } = await dispatch(box, ollama.host);
        if (code !== 0) throw new Error(stderr.replace(/^\[harness\] erro: /m, "").trim());
        return undefined;
      },
      onSettled: (event) => settled.push(event),
    });
    const actions = parseMaestroActions("[[dispatch: agente=dev, id=a, epico=ABC-1, tarefa=prepare]]\n[[dispatch: agente=local, epico=ABC-1, depois=a, tarefa=diga oi]]");
    const lines = await runDispatches(actions, ["dev", "local"], (accepted) => scheduler.add(accepted.map((action) => ({ action, writes: false }))));
    await scheduler.idle();
    expect(lines[1]).toContain("**local** no ABC-1");
    expect(settled.map((e) => e.error ?? "").join("\n")).toContain("despacho recusado");
    expect(ollama.chats).toBe(0);
  }, 60_000);

  it("o coordenador vê o agente local fora da lista de despacho, com o motivo", async () => {
    const agents = [{ name: "dev", provider: "claude-code" }, { name: "local", provider: "ollama" }] as AgentDef[];
    const team = await dispatchable(agents, getProvider);
    expect(team.names).toEqual(["dev"]);
    expect(team.notes).toEqual([expect.stringContaining("local roda no ollama, que só conversa")]);
  });

  it("conversa direta com o agente local continua funcionando", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    const box = sandbox();
    const first: RunRecord = { id: "a", agent: "local", provider: "ollama", mode: "dispatch", task: "oi", startedAt: "2027-01-02T10:00:00.000Z", updatedAt: "2027-01-02T10:00:01.000Z", durationMs: 1, exitCode: 0, output: "olá", status: "done" };
    writeFileSync(join(box.runs, "a.json"), JSON.stringify(first));
    const prev = process.env.OLLAMA_HOST;
    process.env.OLLAMA_HOST = ollama.host;
    try {
      const done = await new Promise<RunRecord>((ok, no) => void continueRun(box.runs, "a", "e agora?", { getProvider: () => ollamaProvider, brief: async (_, text) => text, restart: () => true, onDone: ok, onFail: no }).catch(no));
      expect(done).toMatchObject({ agent: "local", provider: "ollama", continues: "a", exitCode: 0, output: "feito" });
      expect(ollama.chats).toBe(1);
    } finally {
      if (prev === undefined) delete process.env.OLLAMA_HOST;
      else process.env.OLLAMA_HOST = prev;
    }
  }, 60_000);
});

describe("continuar a conversa com o agente local", () => {
  it("retoma o run terminado do local sem reiniciar, reenviando o histórico gravado com a mensagem nova", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    const box = sandbox();
    const history = [{ role: "user", content: "oi, PROJX-1" }, { role: "assistant", content: "olá" }];
    const first: RunRecord = { id: "a", agent: "local", provider: "ollama", mode: "run", task: "oi, PROJX-1", startedAt: "2027-01-02T10:00:00.000Z", updatedAt: "2027-01-02T10:00:01.000Z", durationMs: 1, exitCode: 0, output: "olá", status: "done", sessionId: JSON.stringify(history) };
    writeFileSync(join(box.runs, "a.json"), JSON.stringify(first));
    expect(blockedReason(first)).toBeUndefined();
    const prev = process.env.OLLAMA_HOST;
    process.env.OLLAMA_HOST = ollama.host;
    try {
      const done = await new Promise<RunRecord>((ok, no) => void continueRun(box.runs, "a", "e agora?", { getProvider: () => ollamaProvider, onDone: ok, onFail: no }).catch(no));
      expect(done).toMatchObject({ agent: "local", provider: "ollama", continues: "a", exitCode: 0, output: "feito" });
      expect(ollama.chats).toBe(1);
      const sent = ollama.bodies[0].messages;
      expect(sent.slice(0, 2)).toEqual(history);
      expect(sent).toHaveLength(3);
      expect(sent[2]).toMatchObject({ role: "user" });
      expect(sent[2].content).toContain("e agora?");
      expect(JSON.parse(done.sessionId!)).toEqual([...history, sent[2], { role: "assistant", content: "feito" }]);
      expect(blockedReason(done)).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.OLLAMA_HOST;
      else process.env.OLLAMA_HOST = prev;
    }
  }, 60_000);
});

describe("preflight do modelo do Ollama", () => {
  it("preflight falha antes do run quando o modelo configurado não existe, e nomeia o modelo", async () => {
    const ollama = await fakeOllama(["qwen3:8b"]);
    stop = ollama.close;
    const box = sandbox("modelo-inexistente:1b");
    const { code, stderr } = await run(box, ollama.host);
    expect(code).not.toBe(0);
    expect(stderr).toContain("não tem o modelo modelo-inexistente:1b");
    expect(stderr).not.toContain("fora do ar");
    expect(ollama.chats).toBe(0);
    expect(records(box.runs)).toEqual([]);
  }, 60_000);

  it("preflight passa quando o modelo configurado existe", async () => {
    const ollama = await fakeOllama(["qwen3:8b", "llama3.1:latest"]);
    stop = ollama.close;
    const box = sandbox("llama3.1");
    const { code, stderr } = await run(box, ollama.host);
    expect(stderr).not.toContain("indisponível");
    expect(code).toBe(0);
    expect(ollama.chats).toBe(1);
    expect(records(box.runs)).toHaveLength(1);
  }, 60_000);
});
