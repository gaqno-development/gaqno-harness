import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAgents } from "../src/agents.js";
import { dispatchable } from "../src/dispatchable.js";
import { dismiss, loadHidden } from "../src/hidden.js";
import { agentsContext } from "../src/maestro.js";
import { getProvider, ollamaProvider } from "../src/providers.js";
import { withRetries } from "../src/retry.js";
import { attentionItems } from "../src/tui/attention.js";
import { applyKey, initialTuiState } from "../src/tui/state.js";
import type { AgentDef, RunRecord } from "../src/types.js";

const NOW = Date.parse("2027-01-02T03:00:00.000Z");
const run = (id: string, over: Partial<RunRecord> = {}): RunRecord => ({ id, agent: "local", provider: "ollama", mode: "dispatch", epic: "ABC-1", card: "ABC-2", task: "revisar a prova inteira", startedAt: "2027-01-02T02:00:00.000Z", durationMs: 1, exitCode: 1, output: "Ollama respondeu 404", ...over });
const installed = (...names: string[]) => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { body: string }) => {
    if (url.endsWith("/api/tags")) return new Response(JSON.stringify({ models: names.map((name) => ({ name })) }));
    const { model } = JSON.parse(init!.body) as { model: string };
    asked.push(model);
    return names.includes(model) ? new Response('{"message":{"content":"ok"}}') : new Response('{"error":"model not found"}', { status: 404 });
  });
  return asked;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Ollama", () => {
  it("sem modelo escolhido, usa um que está baixado", async () => {
    vi.stubEnv("OLLAMA_MODEL", undefined);
    const asked = installed("qwen3:8b");
    expect((await ollamaProvider.run({ prompt: "oi", cwd: "." })).exitCode).toBe(0);
    expect(asked).toEqual(["qwen3:8b"]);
  });

  it("sem modelo baixado, ou sem o escolhido, não está disponível e diz o comando", async () => {
    vi.stubEnv("OLLAMA_MODEL", undefined);
    installed();
    expect(await ollamaProvider.available()).toMatchObject({ ok: false, detail: expect.stringContaining("ollama pull") });
    vi.stubEnv("OLLAMA_MODEL", "llama3.1");
    installed("qwen3:8b");
    expect(await ollamaProvider.available()).toMatchObject({ ok: false, detail: expect.stringContaining("ollama pull llama3.1") });
    installed("llama3.1:latest");
    expect((await ollamaProvider.available()).ok).toBe(true);
  });

  it("modelo que falta não é tentado de novo", async () => {
    installed("qwen3:8b");
    const { text, exitCode } = await ollamaProvider.run({ prompt: "oi", model: "llama3.1", cwd: "." });
    const resume = vi.fn();
    const last = await withRetries(run("a", { output: text, exitCode }), { max: 5, delayMs: 0, resume, mark: async () => {}, taken: async () => false });
    expect(last.id).toBe("a");
    expect(resume).not.toHaveBeenCalled();
  });
});

describe("quem pode receber trabalho", () => {
  const agent = (name: string, provider: string): AgentDef => ({ name, provider, skills: [], prompt: "", file: "" }) as AgentDef;

  it("avisa que o agente só conversa, e tira da lista quem está fora", async () => {
    vi.stubEnv("OLLAMA_MODEL", undefined);
    installed("qwen3:8b");
    const agents = [agent("dev", "claude-code"), agent("local", "ollama")];
    const up = await dispatchable(agents, getProvider);
    expect(up.names).toEqual(["dev", "local"]);
    expect(agentsContext(up.names, up.notes)).toContain("local só conversa");
    installed();
    expect(await dispatchable(agents, getProvider)).toMatchObject({ names: ["dev"], notes: [expect.stringContaining("local está fora")] });
  });

  it("o pacote traz um revisor que lê arquivos e não escreve", async () => {
    const revisor = (await loadAgents(join(import.meta.dirname, "..", "harness", "agents"))).find((a) => a.name === "revisor")!;
    expect(revisor.readOnly).toBe(true);
    expect(getProvider(revisor.provider).handsOn).toBe(true);
  });
});

describe("falhas na aba Atenção", () => {
  const ids = (records: RunRecord[], dismissed?: string[]) => attentionItems({ records, dismissed }, NOW).map((i) => i.id);

  it("some quando o mesmo agente conclui depois no mesmo card, ou quando é dispensada", () => {
    const later = { startedAt: "2027-01-02T02:30:00.000Z" };
    expect(ids([run("a"), run("b", { ...later, exitCode: 0 })])).toEqual([]);
    expect(ids([run("a"), run("b", later)])).toEqual(["b", "a"]);
    expect(ids([run("a"), run("b", { ...later, exitCode: 0, card: "ABC-3" })])).toEqual(["a"]);
    expect(ids([run("a"), run("b", later)], ["a"])).toEqual(["b"]);
  });

  it("r pede para refazer com a tarefa inteira; d dispensa uma; D, todas", () => {
    const attentionFailures = attentionItems({ records: [run("a"), run("b")] }, NOW);
    const press = (key: string) => applyKey({ ...initialTuiState(), view: "attention" }, key, [], { attentionFailures });
    const [first] = attentionFailures;
    expect(press("d").dismiss).toEqual([first.id]);
    expect(press("D").dismiss).toHaveLength(2);
    expect(press("r")).toMatchObject({ dismiss: [first.id], submit: expect.stringContaining("revisar a prova inteira") });
  });

  it("a dispensa fica gravada, sem repetir", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "harness-falhas-")), "dispensados.json");
    await dismiss(path, ["a"]);
    await dismiss(path, ["a", "b"]);
    expect(await loadHidden(path)).toEqual(["a", "b"]);
  });
});
