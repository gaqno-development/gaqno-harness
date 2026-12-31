import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeLine, LiveHub, LiveSession, ruleFor } from "../src/live.js";
import { claudeCodeProvider } from "../src/providers.js";
import { shutdownRuns, cancelRunById, runAndRecord } from "../src/run.js";

const ask = (id: string, tool: string, input: Record<string, unknown>) =>
  JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: tool, input } }) + "\n";
const RESULT = JSON.stringify({ type: "result", result: "ok" }) + "\n";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function open(hub = new LiveHub(), runId = "run-1", graceMs = 30) {
  const written: any[] = [];
  let ended = 0;
  const session = new LiveSession({ hub, runId, agent: "dev", epic: "DEMO-1" }, { graceMs });
  session.connect({ write: (s) => written.push(JSON.parse(s)), end: () => ended++ }, "faça a tarefa");
  return { hub, session, written, ended: () => ended };
}

describe("protocolo da sessão viva", () => {
  it("decodifica pedido, retirada, result e linha que não é JSON", () => {
    expect(decodeLine(ask("a", "Bash", { command: "ls" }))).toEqual({ kind: "permission", id: "a", toolName: "Bash", input: { command: "ls" }, description: undefined });
    expect(decodeLine('{"type":"control_cancel_request","request_id":"a"}')).toEqual({ kind: "cancel", id: "a" });
    expect(decodeLine(RESULT)).toEqual({ kind: "result", text: "ok" });
    expect(decodeLine("aviso qualquer")).toEqual({ kind: "other" });
    expect(decodeLine("null")).toEqual({ kind: "other" });
  });

  it("o prompt vai como mensagem user; allow devolve o input original e deny leva o motivo", () => {
    const { session, written, hub } = open();
    expect(written[0]).toEqual({ type: "user", message: { role: "user", content: "faça a tarefa" } });
    const input = { command: "ls \u202e x", timeout: 5 };
    session.feed(ask("a", "Bash", input) + ask("b", "Write", { file_path: "x", content: "y" }));
    const [a, b] = hub.pending();
    expect(written).toHaveLength(1); // sem resposta, espera
    expect(hub.respond(a.key, { behavior: "allow" })).toBe(true);
    expect(hub.respond(a.key, { behavior: "allow" })).toBe(false); // não responde duas vezes
    hub.respond(b.key, { behavior: "deny", message: "fora do escopo" });
    expect(written[1]).toEqual({ type: "control_response", response: { subtype: "success", request_id: "a", response: { behavior: "allow", updatedInput: input } } });
    expect(written[2].response.response).toEqual({ behavior: "deny", message: "fora do escopo" });
    expect(hub.pending()).toHaveLength(0);
  });

  it("subtype desconhecido e can_use_tool malformado recebem erro, nunca allow", () => {
    const { session, written, hub } = open();
    session.feed('{"type":"control_request","request_id":"z","request":{"subtype":"coisa_nova"}}\n');
    session.feed('{"type":"control_request","request_id":"y","request":{"subtype":"can_use_tool","tool_name":"Bash"}}\n');
    expect(written.slice(1).map((w) => [w.response.subtype, w.response.request_id])).toEqual([["error", "z"], ["error", "y"]]);
    expect(hub.pending()).toHaveLength(0);
  });

  it("linha partida entre chunks é remontada; a retirada do CLI tira o pedido da fila", () => {
    const { session, hub } = open();
    const line = ask("a", "Bash", { command: "ls" });
    session.feed(line.slice(0, 20));
    expect(hub.pending()).toHaveLength(0);
    session.feed(line.slice(20));
    expect(hub.pending()).toHaveLength(1);
    session.feed('{"type":"control_cancel_request","request_id":"a"}\n');
    expect(hub.pending()).toHaveLength(0);
  });

  it("dois agentes com o mesmo request_id não se confundem", () => {
    const hub = new LiveHub();
    const one = open(hub, "run-1");
    const two = open(hub, "run-2");
    one.session.feed(ask("r", "Bash", { command: "um" }));
    two.session.feed(ask("r", "Bash", { command: "dois" }));
    one.session.feed(ask("r2", "Bash", { command: "três" }));
    expect(hub.pending().map((p) => p.input.command)).toEqual(["um", "dois", "três"]); // ordem de chegada
    hub.respond(hub.pending()[1].key, { behavior: "allow" });
    expect(one.written).toHaveLength(1);
    expect(two.written[1].response.response.updatedInput).toEqual({ command: "dois" });
  });
});

describe("permitir neste run", () => {
  it("Bash só vale para o mesmo comando exato, com os mesmos parâmetros; a descrição não conta", () => {
    const { session, written, hub } = open();
    session.feed(ask("a", "Bash", { command: "npm test", description: "x" }));
    hub.respond(hub.pending()[0].key, { behavior: "allow", remember: true });
    session.feed(ask("b", "Bash", { description: "y", command: "npm test" }));
    expect(written[2].response).toMatchObject({ request_id: "b", response: { behavior: "allow" } });
    session.feed(ask("c", "Bash", { command: "npm test; rm x" }) + ask("d", "Bash", { command: "npm test", dangerouslyDisableSandbox: true }));
    expect(hub.pending().map((p) => p.requestId)).toEqual(["c", "d"]);
  });

  it("ferramenta de arquivo vale para o run; as demais só para o pedido idêntico; outro run não herda", () => {
    expect(ruleFor("Write", { file_path: "a" }).id).toBe(ruleFor("Write", { file_path: "b" }).id);
    expect(ruleFor("mcp__db__sql", { q: "a" }).id).not.toBe(ruleFor("mcp__db__sql", { q: "b" }).id);
    const hub = new LiveHub();
    const one = open(hub, "run-1");
    const two = open(hub, "run-2");
    one.session.feed(ask("a", "Write", { file_path: "a" }) + ask("b", "Write", { file_path: "b" }));
    hub.respond(hub.pending()[0].key, { behavior: "allow", remember: true });
    expect(hub.pending()).toHaveLength(0); // o que já esperava sob a mesma regra também sai
    two.session.feed(ask("a", "Write", { file_path: "a" }));
    expect(hub.pending()).toHaveLength(1);
  });
});

describe("fim da sessão e mensagem no meio do trabalho", () => {
  it("sem mensagem extra, fecha o stdin no result e recusa envio depois", () => {
    const { session, ended, hub } = open();
    expect(ended()).toBe(0);
    session.feed(RESULT);
    expect(ended()).toBe(1);
    expect(hub.send("run-1", "tarde demais")).toBe(false);
  });

  it("mensagem perto do fim: espera o turno seguinte e guarda os dois results", async () => {
    const { session, ended, hub } = open();
    expect(hub.send("run-1", "mais uma coisa")).toBe(true);
    session.feed(RESULT);
    expect(ended()).toBe(0);
    session.feed('{"type":"assistant","message":{"content":[]}}\n');
    await wait(60);
    expect(ended()).toBe(0); // o segundo turno está aberto
    session.feed(JSON.stringify({ type: "result", result: "segundo" }) + "\n");
    await wait(60);
    expect(ended()).toBe(1);
    expect(session.resultText()).toBe("ok\n\nsegundo");
  });

  it("mensagem enviada entre o result e o fechamento segura a sessão até o próximo result", async () => {
    const { session, ended, hub } = open();
    hub.send("run-1", "a");
    session.feed(RESULT);
    expect(hub.send("run-1", "b")).toBe(true);
    await wait(60);
    expect(ended()).toBe(0);
    session.feed(RESULT);
    await wait(60);
    expect(ended()).toBe(1);
  });

  it("não fecha com pedido pendente, mesmo depois do result", async () => {
    const { session, ended, hub } = open();
    session.feed(ask("a", "Bash", { command: "ls" }) + RESULT);
    await wait(60);
    expect(ended()).toBe(0);
    hub.respond(hub.pending()[0].key, { behavior: "deny", message: "não" });
    await wait(60);
    expect(ended()).toBe(1);
  });

  it("encerrar nega o que está pendente e o que ainda chegar", () => {
    const { session, written, hub } = open();
    session.feed(ask("a", "Bash", { command: "ls" }));
    hub.close();
    session.feed(ask("b", "Bash", { command: "ls" }));
    expect(written.slice(1).map((w) => w.response.response.behavior)).toEqual(["deny", "deny"]);
    expect(hub.pending()).toHaveLength(0);
    expect(hub.send("run-1", "x")).toBe(false);
  });
});

describe("com um processo de verdade (claude falso no PATH)", () => {
  let dir: string;
  let log: string;
  const saved = { ...process.env };
  const events = () => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const start = (hub: LiveHub | undefined, prompt: string) =>
    runAndRecord(join(dir, "runs"), { agent: "dev", provider: claudeCodeProvider, mode: "dispatch", epic: "DEMO-1", task: prompt, prompt, cwd: dir, live: hub });
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 200 && !ok(); i++) await wait(20);
    expect(ok()).toBe(true);
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "harness-live-"));
    log = join(dir, "log.jsonl");
    writeFileSync(join(dir, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${resolve("tests/fixtures/fake-claude.mjs")}" "$@"\n`);
    chmodSync(join(dir, "claude"), 0o755);
    process.env.PATH = `${dir}:${saved.PATH}`;
    process.env.FAKE_CLAUDE_LOG = log;
  });
  afterEach(() => {
    process.env = { ...saved };
    rmSync(dir, { recursive: true, force: true });
  });

  it("espera a decisão, roda e termina; o modo de permissão não é tocado", async () => {
    const hub = new LiveHub();
    const run = start(hub, "CENARIO=bash");
    await until(() => hub.pending().length === 1);
    expect(hub.pending()[0]).toMatchObject({ agent: "dev", epic: "DEMO-1", toolName: "Bash" });
    hub.respond(hub.pending()[0].key, { behavior: "allow" });
    const record = await run;
    expect(record).toMatchObject({ exitCode: 0, status: "done", output: "decisão: allow" });
    const { args } = events()[0];
    expect(args).toContain("--permission-prompt-tool");
    expect(args.join(" ")).not.toMatch(/bypass|permission-mode|skip-permissions/);
    expect(args.join(" ")).not.toContain("CENARIO"); // o prompt vai por stdin
    expect(hub.sessions()).toHaveLength(0);
  });

  it("sem canal vivo, o claude segue como hoje: prompt no argumento e sem stdio de permissão", async () => {
    await start(undefined, "oi");
    expect(events()[0].args.slice(0, 2)).toEqual(["-p", "oi"]);
    expect(events()[0].args).not.toContain("--permission-prompt-tool");
  });

  it("a mensagem que chega tarde vira outro turno e não se perde", async () => {
    const hub = new LiveHub();
    const run = start(hub, "CENARIO=tardia");
    await until(() => hub.sessions().length === 1);
    expect(hub.send(hub.sessions()[0].runId, "mais isto")).toBe(true);
    const record = await run;
    expect(record.output).toContain("segundo turno: mais isto");
    expect(record.output).toContain("primeiro turno");
  }, 15_000);

  it("cancelar o run com pedido pendente encerra o processo e limpa a fila", async () => {
    const hub = new LiveHub();
    const run = start(hub, "CENARIO=bash");
    await until(() => hub.pending().length === 1);
    await cancelRunById(join(dir, "runs"), hub.pending()[0].runId);
    expect((await run).cancelled).toBe(true);
    expect(hub.pending()).toHaveLength(0);
    expect(alive(events()[0].pid)).toBe(false);
  });

  it("run que nasce enquanto a TUI fecha não fica trabalhando sozinho", async () => {
    const hub = new LiveHub();
    const run = start(hub, "CENARIO=bash");
    hub.close(); // fecha antes de o processo existir
    expect((await run).cancelled).toBe(true);
    await expect(start(hub, "CENARIO=bash")).rejects.toThrow("encerrada");
  });

  it("sair da TUI derruba até o processo que ignora SIGTERM", async () => {
    process.env.FAKE_CLAUDE_TEIMOSO = "1";
    process.env.HARNESS_KILL_GRACE_MS = "200";
    const hub = new LiveHub();
    const run = start(hub, "CENARIO=bash");
    await until(() => hub.pending().length === 1);
    hub.close();
    expect(await shutdownRuns()).toBe(1);
    // Quem sai por sinal chama process.exit logo depois: o record já tem de estar fechado.
    const file = readdirSync(join(dir, "runs"))[0];
    expect(JSON.parse(readFileSync(join(dir, "runs", file), "utf8"))).toMatchObject({ status: "cancelled", cancelled: true });
    await run;
    expect(alive(events()[0].pid)).toBe(false);
  });
});
