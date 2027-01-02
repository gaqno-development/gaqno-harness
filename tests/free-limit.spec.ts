import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { agentRows } from "../src/agent-rows.js";
import { nextTry, pickProvider, quotaUntil } from "../src/failover.js";
import { withRetries } from "../src/retry.js";
import { runAndRecord } from "../src/run.js";
import { RunFiles } from "../src/run-files.js";
import { opencodeParser, parseAll } from "../src/transcript.js";
import { continueRun } from "../src/tui/session-data.js";
import { runOutcome, type AgentDef, type Provider, type ProviderRunResult, type RunRecord } from "../src/types.js";

const MIN = 60_000;
const FREE_LIMIT = parseAll(opencodeParser(), JSON.stringify({ type: "error", sessionID: "oc-1", error: { type: "provider.free-limit", message: "Free tier exhausted for today" } })).text;
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const scripted = (id: string, answers: Omit<ProviderRunResult, "durationMs">[], seen: string[]): Provider => ({
  id,
  resumable: true,
  handsOn: true,
  available: async () => ({ ok: true, detail: "" }),
  run: async () => (seen.push(id), { ...(answers.shift() ?? { text: "feito", exitCode: 0 }), durationMs: 1, sessionId: `s-${id}` }),
});

async function harness(opencodeAnswers: Omit<ProviderRunResult, "durationMs">[]) {
  const dir = await mkdtemp(join(tmpdir(), "free-limit-"));
  dirs.push(dir);
  const seen: string[] = [];
  const opencode = scripted("opencode", opencodeAnswers, seen);
  const codex = scripted("codex", [{ text: "PROJX-1 entregue", exitCode: 0 }], seen);
  const providers = [opencode, codex];
  const byId = (id: string) => providers.find((p) => p.id === id)!;
  const records = () => new RunFiles(dir).read();
  const deps = async (now = Date.now()) => ({ providers, records: await records(), now, continuing: true });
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
