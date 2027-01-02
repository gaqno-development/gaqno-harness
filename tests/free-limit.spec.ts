import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { agentRows } from "../src/agent-rows.js";
import { applyConfigToEnv, saveConfig } from "../src/config.js";
import { nextTry, pickProvider, quotaUntil } from "../src/failover.js";
import { outOfQuota, withRetries } from "../src/retry.js";
import { runAndRecord } from "../src/run.js";
import { RunFiles } from "../src/run-files.js";
import { openRouterProvider } from "../src/providers.js";
import { opencodeParser, parseAll } from "../src/transcript.js";
import { continueRun } from "../src/tui/session-data.js";
import { runOutcome, type AgentDef, type Provider, type ProviderRunResult, type RunRecord } from "../src/types.js";

const MIN = 60_000;
const FREE_LIMIT = parseAll(opencodeParser(), JSON.stringify({ type: "error", sessionID: "oc-1", error: { type: "provider.free-limit", message: "Free tier exhausted for today" } })).text;
const dirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await saveConfig({ openrouter: undefined });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const scripted = (id: string, answers: Omit<ProviderRunResult, "durationMs">[], seen: string[]): Provider => ({
  id,
  resumable: true,
  handsOn: true,
  available: async () => ({ ok: true, detail: "" }),
  run: async () => (seen.push(id), { ...(answers.shift() ?? { text: "feito", exitCode: 0 }), durationMs: 1, sessionId: `s-${id}` }),
});

async function harness(opencodeAnswers: Omit<ProviderRunResult, "durationMs">[], reserve?: { others: Provider[]; readOnly?: boolean }) {
  const dir = await mkdtemp(join(tmpdir(), "free-limit-"));
  dirs.push(dir);
  const seen: string[] = [];
  const opencode = scripted("opencode", opencodeAnswers, seen);
  const codex = scripted("codex", [{ text: "PROJX-1 entregue", exitCode: 0 }], seen);
  const providers = [opencode, ...(reserve?.others ?? [codex])];
  const byId = (id: string) => providers.find((p) => p.id === id)!;
  const records = () => new RunFiles(dir).read();
  const deps = async (now = Date.now()) => ({ providers, records: await records(), now, continuing: true, readOnly: reserve?.readOnly });
  const pick = async () => {
    const provider = (await pickProvider(opencode, await deps())) ?? opencode;
    return { provider, takeover: provider.id !== opencode.id };
  };
  const resume = (root: string, message: string) =>
    new Promise<RunRecord>((onDone, onFail) => void continueRun(dir, root, message, { getProvider: byId, pick, brief: async (_, text) => text, onDone, onFail }).catch(onFail));
  const settle = (first: RunRecord, root = first.id) =>
    withRetries(first, { max: 3, delayMs: 0, nextQuota: async () => nextTry(opencode, await deps()), mark: async () => {}, taken: async () => false, resume: (_, message) => resume(root, message) });
  const first = () => runAndRecord(dir, { agent: "dev", provider: opencode, mode: "dispatch", epic: "PROJX-1", task: "PROJX-1", prompt: "PROJX-1", cwd: dir });
  return { opencode, seen, records, deps, pick, resume, settle, first };
}

const dev = { name: "dev", provider: "opencode", skills: [], prompt: "dev", file: "dev.md" } as unknown as AgentDef;

async function expectSwitched(h: Awaited<ReturnType<typeof harness>>, final: RunRecord, limited: RunRecord) {
  expect(final).toMatchObject({ provider: "codex", continues: limited.id, exitCode: 0, takeover: true });
  expect(runOutcome(final)).toBe("ok");
  const all = await h.records();
  expect(agentRows([dev], all)[0]).toMatchObject({ done: all.length - 1, failed: 0 });
  const end = Date.parse(limited.updatedAt!);
  expect(quotaUntil("opencode", all, end + MIN)).toBe(end + 30 * MIN);
  expect((await pickProvider(h.opencode, await h.deps(end + 29 * MIN)))?.id).toBe("codex");
  expect((await pickProvider(h.opencode, await h.deps(end + 31 * MIN)))?.id).toBe("opencode");
}

it("o limite gratuito do opencode manda a mesma tarefa para o próximo provider, sem contar como falha", async () => {
  const h = await harness([{ text: FREE_LIMIT, exitCode: 1 }]);
  expect(FREE_LIMIT).toBe("provider.free-limit: Free tier exhausted for today");
  const limited = await h.first();
  const final = await h.settle(limited);
  expect(h.seen).toEqual(["opencode", "codex"]);
  await expectSwitched(h, final, limited);
  expect((await h.pick()).provider.id).toBe("codex");
});

it("o continueRun que bate o limite gratuito também troca de provider pelo pickProvider", async () => {
  const h = await harness([{ text: "primeira parte", exitCode: 0 }, { text: FREE_LIMIT, exitCode: 1 }]);
  const opened = await h.first();
  expect((await h.pick()).provider.id).toBe("opencode");
  const limited = await h.resume(opened.id, "segue no PROJX-1");
  expect(limited).toMatchObject({ provider: "opencode", continues: opened.id, exitCode: 1 });
  const final = await h.settle(limited, opened.id);
  expect(h.seen).toEqual(["opencode", "opencode", "codex"]);
  await expectSwitched(h, final, limited);
  const after = await h.resume(opened.id, "e o resto?");
  expect(after).toMatchObject({ provider: "codex", continues: final.id, exitCode: 0 });
});

const TEST_KEY = "or-chave-falsa-de-teste";

const RATE_LIMITED = JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day", code: 429 } });

function fakeOpenRouter(status = 200) {
  const models: string[] = [];
  vi.stubGlobal("fetch", async (_: string, init: { body: string }) => {
    models.push(JSON.parse(init.body).model);
    if (status !== 200) return new Response(RATE_LIMITED, { status });
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "PROJX-1 revisado" } }] }), { status: 200 });
  });
  return models;
}

async function configuredModel(model?: string) {
  vi.stubEnv("HARNESS_OPENROUTER_MODEL", undefined);
  if (model) await saveConfig({ openrouter: { model } });
  await applyConfigToEnv();
}

it("com a chave, o opencode no provider.free-limit cai no OpenRouter com o modelo da configuração, para quem não escreve", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", TEST_KEY);
  await configuredModel("acme/modelo:free");
  const models = fakeOpenRouter();
  const offline = { ...scripted("codex", [], []), available: async () => ({ ok: false, detail: "" }) };
  const h = await harness([{ text: FREE_LIMIT, exitCode: 1 }], { others: [openRouterProvider, offline], readOnly: true });
  const limited = await h.first();
  expect(await nextTry(h.opencode, await h.deps())).toBeLessThanOrEqual(Date.now());
  const final = await h.settle(limited);
  expect(final).toMatchObject({ provider: "openrouter", continues: limited.id, exitCode: 0, takeover: true, output: "PROJX-1 revisado" });
  expect(models).toEqual(["acme/modelo:free"]);
});

it("com o OpenRouter respondendo 429, o leitor no provider.free-limit volta a esperar a cota do opencode, sem virar run falho", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", TEST_KEY);
  const models = fakeOpenRouter(429);
  const h = await harness([{ text: FREE_LIMIT, exitCode: 1 }, { text: "PROJX-1 revisado no opencode", exitCode: 0 }], { others: [openRouterProvider], readOnly: true });
  const limited = await h.first();
  vi.useFakeTimers({ toFake: ["Date"] });
  const waits: number[] = [];
  const final = await withRetries(limited, {
    max: 3,
    delayMs: 0,
    nextQuota: async () => {
      const at = (await nextTry(h.opencode, await h.deps()))!;
      waits.push(at - Date.now());
      vi.setSystemTime(at);
      return at;
    },
    mark: async () => {},
    taken: async () => false,
    resume: (_, message) => h.resume(limited.id, message),
  });
  const all = await h.records();
  const rejected = all.find((r) => r.provider === "openrouter")!;
  expect(rejected.output).toContain("OpenRouter respondeu 429");
  expect(outOfQuota(rejected)).toBe(true);
  expect(models).toHaveLength(1);
  expect(waits[0]).toBe(0);
  expect(waits[1]).toBe(Date.parse(limited.updatedAt!) + 30 * MIN + 30_000 - Date.parse(rejected.updatedAt!));
  expect(final).toMatchObject({ provider: "opencode", exitCode: 0, output: "PROJX-1 revisado no opencode" });
  expect(h.seen).toEqual(["opencode", "opencode"]);
  expect(agentRows([dev], all)[0]).toMatchObject({ failed: 0 });
});

it("o OpenRouter é o último candidato: com outro provider que mexe na máquina, o free-limit vai para ele", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", TEST_KEY);
  const h = await harness([{ text: FREE_LIMIT, exitCode: 1 }], { others: [openRouterProvider, scripted("codex", [], [])], readOnly: true });
  await h.first();
  expect((await h.pick()).provider.id).toBe("codex");
});

it("sem a chave, o provider.free-limit não cai no OpenRouter", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", undefined);
  const models = fakeOpenRouter();
  const h = await harness([{ text: FREE_LIMIT, exitCode: 1 }], { others: [openRouterProvider], readOnly: true });
  await h.first();
  expect(await pickProvider(h.opencode, await h.deps())).toBeUndefined();
  expect(models).toEqual([]);
});

it("o agente executor, que escreve arquivo, não cai no OpenRouter no provider.free-limit", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", TEST_KEY);
  const models = fakeOpenRouter();
  const h = await harness([{ text: FREE_LIMIT, exitCode: 1 }], { others: [openRouterProvider] });
  await h.first();
  expect(await pickProvider(h.opencode, await h.deps())).toBeUndefined();
  expect(await nextTry(h.opencode, await h.deps())).toBeGreaterThan(Date.now());
  expect(models).toEqual([]);
});

it("com HARNESS_FALLBACK=0, o provider.free-limit não troca de provider, nem para o OpenRouter", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", TEST_KEY);
  vi.stubEnv("HARNESS_FALLBACK", "0");
  const models = fakeOpenRouter();
  const h = await harness([{ text: FREE_LIMIT, exitCode: 1 }], { others: [openRouterProvider], readOnly: true });
  await h.first();
  expect(await pickProvider(h.opencode, await h.deps())).toBeUndefined();
  expect(models).toEqual([]);
});

it("sem modelo na configuração, o OpenRouter usa z-ai/glm-5.3:free", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", TEST_KEY);
  await configuredModel();
  const models = fakeOpenRouter();
  await openRouterProvider.run({ prompt: "PROJX-1", cwd: tmpdir() });
  expect(models).toEqual(["z-ai/glm-5.3:free"]);
});
