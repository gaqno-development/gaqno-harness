import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Coordinators } from "../src/coordinator.js";
import { handoff, nextTry, pickProvider, quotaUntil } from "../src/failover.js";
import { interruptedRuns } from "../src/reopen.js";
import { withRetries } from "../src/retry.js";
import { cancelRunById, runAndRecord } from "../src/run.js";
import { codexParser, parseAll } from "../src/transcript.js";
import { cancelTargets } from "../src/tui/attention.js";
import { continueRun } from "../src/tui/session-data.js";
import type { Provider, ProviderRunInput, RunRecord } from "../src/types.js";

const now = Date.parse("2026-12-30T12:00:00.000Z");
const MIN = 60_000;
const NO_QUOTA = "You've hit your 5-hour limit · resets 9am";
const limits = (used: number, resetsAt = now + 40 * MIN) => ({ at: now - 2 * MIN, windows: [{ id: "five_hour" as const, used, resetsAt }] });
const rec = (p: Partial<RunRecord> = {}): RunRecord => ({ id: "a", agent: "dev", provider: "claude-code", mode: "dispatch", task: "t", epic: "E-1", startedAt: "2026-12-30T11:50:00.000Z", updatedAt: "2026-12-30T11:58:00.000Z", durationMs: 1, exitCode: 1, output: NO_QUOTA, status: "done", sessionId: "s", ...p });
const fake = (id: string, p: Partial<Provider> = {}): Provider => ({ id, resumable: true, handsOn: true, available: async () => ({ ok: true, detail: "" }), run: async () => ({ text: "ok", exitCode: 0, durationMs: 1 }), ...p });
const claude = fake("claude-code");
const codex = fake("codex");
const deps = (records: RunRecord[], providers = [claude, codex]) => ({ providers, records, now });

afterEach(() => vi.unstubAllEnvs());

it("sabe até quando o provider está sem cota", () => {
  expect(quotaUntil("claude-code", [rec({ limits: limits(1) })], now)).toBe(now + 40 * MIN);
  expect(quotaUntil("claude-code", [rec({ limits: limits(0.9), exitCode: 0, output: "" })], now)).toBeUndefined();
  // Zerou: a falha antiga não prende mais ninguém.
  expect(quotaUntil("claude-code", [rec({ limits: limits(1, now - MIN) })], now)).toBeUndefined();
  // Recusou sem dizer quando volta: espera às cegas, por um tempo.
  expect(quotaUntil("claude-code", [rec()], now)).toBe(now + 28 * MIN);
  // Atendeu mesmo com a janela cheia (excedente ligado).
  expect(quotaUntil("claude-code", [rec({ limits: limits(1) }), rec({ id: "b", exitCode: 0, output: "feito", updatedAt: "2026-12-30T11:59:00.000Z" })], now)).toBeUndefined();
});

it("sem cota, passa para outro conectado que mexe na máquina, e volta ao do agente quando dá", async () => {
  const out = [rec({ limits: limits(1) })];
  expect((await pickProvider(claude, deps([])))?.id).toBe("claude-code");
  expect((await pickProvider(claude, deps(out)))?.id).toBe("codex");
  expect(await pickProvider(claude, deps(out, [claude, fake("openrouter", { handsOn: undefined }), fake("x", { available: async () => ({ ok: false, detail: "" }) })]))).toBeUndefined();
  expect(await pickProvider(claude, { ...deps(out), skip: ["codex"] })).toBeUndefined();
  vi.stubEnv("HARNESS_FALLBACK", "0");
  expect(await pickProvider(claude, deps(out))).toBeUndefined();
});

it("quem só conversa nunca é trocado por quem mexe na máquina", async () => {
  const chat = fake("openrouter", { handsOn: undefined });
  expect(await pickProvider(chat, deps([rec({ provider: "openrouter" })], [chat, claude, codex]))).toBeUndefined();
});

it("todos sem cota: espera o primeiro que volta, e longe demais desiste", async () => {
  const out = rec({ limits: limits(1) });
  expect(await nextTry(claude, deps([out]))).toBe(now);
  const both = (at: number) => deps([rec({ limits: limits(1, now + 300 * MIN) }), rec({ id: "c", provider: "codex", limits: limits(1, at) })]);
  expect(await nextTry(claude, both(now + 20 * MIN))).toBe(now + 20 * MIN + 30_000);
  expect(await nextTry(claude, deps([rec({ limits: limits(1, now + 3_000 * MIN) })], [claude]))).toBeUndefined();
});

it("a falta de cota é retomada na hora marcada; no coordenador, só ela", async () => {
  const said: string[] = [];
  const marks: unknown[] = [];
  const base = { max: 5, delayMs: 0, mark: async (_: RunRecord, r: RunRecord["retry"]) => void marks.push(r?.at), taken: async () => false, resume: async (_: RunRecord, m: string) => (said.push(m), rec({ id: "b", exitCode: 0, output: "feito" })) };
  const at = Date.now() + 30;
  expect(await withRetries(rec(), { ...base, nextQuota: async () => at })).toMatchObject({ id: "b" });
  expect(Date.now()).toBeGreaterThanOrEqual(at);
  expect(marks).toEqual([at, undefined]);
  expect(said[0]).toMatch(/limite de uso do plano acabou[\s\S]*sem recomeçar/);
  expect(await withRetries(rec({ output: "quebrou" }), { ...base, quotaOnly: true, nextQuota: async () => 0 })).toMatchObject({ id: "a" });
  expect(await withRetries(rec(), { ...base, nextQuota: async () => undefined })).toMatchObject({ id: "a" });
  expect(said).toHaveLength(1);
});

it("reabrir traz de volta quem parou por falta de cota; erro comum, não", () => {
  const dead = { pid: 2 ** 22 - 1, pidStart: "1" };
  expect(interruptedRuns([rec(dead)], now)).toHaveLength(1);
  expect(interruptedRuns([rec({ ...dead, output: "quebrou" })], now)).toHaveLength(0);
});

it("x cancela quem espera a cota, e a espera desiste", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espera-"));
  const waiting = rec({ retry: { at: Date.now() + 60 * MIN, n: 1, max: 5 } });
  await writeFile(join(dir, "a.json"), JSON.stringify(waiting));
  expect(cancelTargets([waiting], "E-1", Date.now())[0].label).toMatch(/retoma em/);
  expect(await cancelRunById(dir, "a")).toBe("wait-cancelled");
  expect(JSON.parse(await readFile(join(dir, "a.json"), "utf8"))).toMatchObject({ status: "cancelled" });
  expect(await cancelRunById(dir, "a")).toBe("already-done");
});

it("a conversa vai para outro provider com o que falta, e volta à sessão original", async () => {
  const dir = await mkdtemp(join(tmpdir(), "troca-"));
  const seen: Record<string, ProviderRunInput[]> = { "claude-code": [], codex: [] };
  const answers = [{ text: NO_QUOTA, exitCode: 1 }, { text: "parte 1 no codex", exitCode: 0 }, { text: "fim", exitCode: 0 }];
  const make = (id: string) => fake(id, { run: async (input) => (seen[id].push(input), { ...answers.shift()!, durationMs: 1, sessionId: `s-${id}` }) });
  const all: Record<string, Provider> = { "claude-code": make("claude-code"), codex: make("codex") };
  const first = await runAndRecord(dir, { agent: "dev", provider: all["claude-code"], model: "opus", mode: "dispatch", task: "corrigir o login", prompt: "PAPEL\ncorrigir o login", cwd: dir });
  const go = (id: string, message: string) =>
    new Promise<RunRecord>((resolve, reject) => void continueRun(dir, first.id, message, { getProvider: (p) => all[p], pick: async () => ({ provider: all[id], takeover: id === "codex" }), brief: async (_, text) => `PAPEL\n${text}`, onDone: resolve, onFail: reject }).catch(reject));
  expect(await go("codex", "segue")).toMatchObject({ provider: "codex", continues: first.id, exitCode: 0, takeover: true });
  const [taken] = seen.codex;
  expect(taken).toMatchObject({ resume: undefined, model: undefined, takeover: true });
  expect(taken.prompt).toMatch(/^PAPEL\n[\s\S]*corrigir o login[\s\S]*MENSAGEM DE AGORA:\nsegue/);
  expect(taken.prompt).not.toContain(NO_QUOTA);
  await go("claude-code", "termina");
  expect(seen["claude-code"][1]).toMatchObject({ resume: "s-claude-code", model: "opus", takeover: false });
  expect(seen["claude-code"][1].prompt).toMatch(/outro modelo seguiu[\s\S]*parte 1 no codex[\s\S]*termina/);
});

it("o pedido que morreu sem resposta segue junto", () => {
  const text = handoff("/runs", [rec({ task: "abrir a PR", exitCode: 0, output: "aberta" }), rec({ id: "b", task: "tratar o review", continues: "a" })], "segue");
  expect(text).toMatch(/TAREFA ORIGINAL:\nabrir a PR[\s\S]*aberta[\s\S]*SEM RESPOSTA:\ntratar o review/);
});

it("o coordenador que trocou de provider continua na mesma conversa", async () => {
  const roots: (string | undefined)[] = [];
  const team = new Coordinators({ maxTurns: 3, active: () => false, plan: async () => [], report: () => {}, turn: async (_, __, root, onStart) => (onStart(), roots.push(root), { record: rec({ id: "no-codex", exitCode: 0 }), raw: "", root: "raiz" }) });
  await team.order("E-1", "anda");
  team.news("E-1", "dev terminou", true);
  await team.idle();
  expect(roots).toEqual([undefined, "raiz"]);
});

it("guarda a sessão do codex, para retomar depois", () => {
  expect(parseAll(codexParser(), '{"type":"thread.started","thread_id":"t-1"}').sessionId).toBe("t-1");
});
