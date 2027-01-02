import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pickProvider, QUOTA_SOFT_LIMIT } from "../src/failover.js";
import { runAndRecord } from "../src/run.js";
import { continueRun } from "../src/tui/session-data.js";
import { attentionItems, renderAttention } from "../src/tui/attention.js";
import { initialTuiState } from "../src/tui/state.js";
import type { PlanLimits, Provider, RunRecord } from "../src/types.js";

const now = Date.parse("2026-12-30T12:00:00.000Z");
const MIN = 60_000;
type WindowId = PlanLimits["windows"][number]["id"];
const limits = (used: number, id: WindowId = "five_hour", resetsAt = now + 40 * MIN, at = now - 2 * MIN): PlanLimits => ({ at, windows: [{ id, used, resetsAt }] });
const rec = (p: Partial<RunRecord> = {}): RunRecord => ({ id: "a", agent: "dev", provider: "claude-code", mode: "dispatch", task: "t", startedAt: "2026-12-30T11:50:00.000Z", updatedAt: "2026-12-30T11:58:00.000Z", durationMs: 1, exitCode: 0, output: "feito", status: "done", ...p });
const fake = (id: string, p: Partial<Provider> = {}): Provider => ({ id, resumable: true, handsOn: true, available: async () => ({ ok: true, detail: "" }), run: async () => ({ text: "ok", exitCode: 0, durationMs: 1 }), ...p });
const claude = fake("claude-code");
const codex = fake("codex");
const pick = (records: RunRecord[], providers = [claude, codex]) => pickProvider(claude, { providers, records, now }).then((p) => p?.id);

const dirs: string[] = [];
const fetchSpy = vi.fn(async () => {
  throw new Error("sem rede nos testes");
});

beforeEach(async () => {
  const home = await mkdtemp(join(tmpdir(), "quota-soft-home-"));
  dirs.push(home);
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchSpy.mockClear();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

it("o limite suave é 0.8", () => expect(QUOTA_SOFT_LIMIT).toBe(0.8));

it("em 79% o despacho fica no provider do agente", async () => {
  expect(await pick([rec({ limits: limits(0.79) })])).toBe("claude-code");
  expect(await pick([rec({ limits: limits(0.79, "seven_day") })])).toBe("claude-code");
});

it("em 80% da janela de 5 horas o despacho novo vai para outro conectado abaixo do limite", async () => {
  expect(await pick([rec({ limits: limits(0.8) })])).toBe("codex");
});

it("em 80% da janela de 7 dias o despacho novo vai para outro conectado abaixo do limite", async () => {
  expect(await pick([rec({ limits: limits(0.8, "seven_day", now + 3 * 24 * 60 * MIN) })])).toBe("codex");
});

it("volta ao provider original quando a janela zera ou o uso medido cai abaixo de 0.8", async () => {
  // resetsAt no passado: a medição de 90% não vale mais.
  expect(await pick([rec({ limits: limits(0.9, "five_hour", now - MIN) })])).toBe("claude-code");
  // Medição nova de 50% depois da de 90%: vale a mais recente.
  const high = rec({ id: "a", limits: limits(0.9, "five_hour", now + 40 * MIN, now - 10 * MIN) });
  const low = rec({ id: "b", limits: limits(0.5, "five_hour", now + 40 * MIN, now - MIN) });
  expect(await pick([high])).toBe("codex");
  expect(await pick([high, low])).toBe("claude-code");
});

it("com todos em 0.8 ou mais fica no original; a troca de 100% continua a mesma", async () => {
  const codexHigh = rec({ id: "c", provider: "codex", limits: limits(0.85) });
  expect(await pick([rec({ limits: limits(0.9) }), codexHigh])).toBe("claude-code");
  // Sem outro conectado, ou com o failover desligado, não há para onde ir.
  expect(await pick([rec({ limits: limits(0.9) })], [claude])).toBe("claude-code");
  vi.stubEnv("HARNESS_FALLBACK", "0");
  expect(await pick([rec({ limits: limits(0.9) })])).toBe("claude-code");
  vi.stubEnv("HARNESS_FALLBACK", "");
  // O original a 100% (sem cota) sai mesmo que o outro esteja acima de 0.8.
  expect(await pick([rec({ limits: limits(1), exitCode: 1, output: "You've hit your 5-hour limit", updatedAt: "2026-12-30T11:57:00.000Z" }), codexHigh])).toBe("codex");
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("acima do limite, a aba Atenção avisa com provider, janela e percentual", () => {
  const records = [rec({ limits: limits(0.834) }), rec({ id: "c", provider: "codex", limits: limits(0.91, "seven_day", now + 3 * 24 * 60 * MIN) })];
  const quota = attentionItems({ records }, now).filter((i) => i.kind === "quota");
  expect(quota.map((i) => i.title)).toEqual(["claude-code em 83% da janela de 5 horas", "codex em 91% da janela de 7 dias"]);
  const screen = renderAttention({ records, commits: [] } as never, { ...initialTuiState(), view: "attention" }, now, 160);
  expect(screen).toContain("PROVEDOR PERTO DO LIMITE DO PLANO");
  expect(screen).toContain("claude-code em 83% da janela de 5 horas");
  // Abaixo do limite, ou com a janela zerada, nada aparece.
  expect(attentionItems({ records: [rec({ limits: limits(0.79) })] }, now)).toEqual([]);
  expect(attentionItems({ records: [rec({ limits: limits(0.9, "five_hour", now - MIN) })] }, now)).toEqual([]);
});

it("um despacho em andamento não muda de provider quando passa do limite", async () => {
  const runsDir = await mkdtemp(join(tmpdir(), "quota-soft-runs-"));
  dirs.push(runsDir);
  const codexRun = vi.fn(codex.run);
  let during: string | undefined;
  const slow = fake("claude-code", {
    run: async (input) => {
      // No meio do trabalho o provider informa 95%: quem está rodando segue nele.
      const crossed = limits(0.95, "five_hour", Date.now() + 40 * MIN, Date.now());
      await input.onProgress?.({ text: "metade", limits: crossed });
      during = await pickProvider(slow, { providers: [slow, { ...codex, run: codexRun }], records: [rec({ id: "running", status: "running", limits: crossed })], now: Date.now() }).then((p) => p?.id);
      return { text: "fim", exitCode: 0, durationMs: 1, limits: crossed };
    },
  });
  const done = await runAndRecord(runsDir, { agent: "dev", provider: slow, mode: "dispatch", task: "t", prompt: "p", cwd: runsDir });
  expect(during).toBe("codex");
  expect(done).toMatchObject({ provider: "claude-code", exitCode: 0, status: "done" });
  expect(codexRun).not.toHaveBeenCalled();
});

it("com a mesma medição de 85%, a conversa que continua fica no provider e o despacho novo troca", async () => {
  const runsDir = await mkdtemp(join(tmpdir(), "quota-soft-continue-"));
  dirs.push(runsDir);
  const used: string[] = [];
  const at85 = () => limits(0.85, "five_hour", Date.now() + 40 * MIN, Date.now());
  const make = (id: string) => fake(id, { run: async () => (used.push(id), { text: "ok", exitCode: 0, durationMs: 1, sessionId: `s-${id}`, limits: id === "claude-code" ? at85() : undefined }) });
  const all: Record<string, Provider> = { "claude-code": make("claude-code"), codex: make("codex") };
  const providers = Object.values(all);
  const first = await runAndRecord(runsDir, { agent: "dev", provider: all["claude-code"], mode: "dispatch", task: "t", prompt: "p", cwd: runsDir });
  expect(first.limits?.windows[0].used).toBe(0.85);
  const deps = (continuing?: boolean) => ({ providers, records: [first], now: Date.now(), continuing });
  // Despacho novo: passa de 80%, vai para outro conectado.
  expect((await pickProvider(all["claude-code"], deps()))?.id).toBe("codex");
  // Mensagem nova na conversa terminada: fica no provider atual.
  const next = await new Promise<RunRecord>((resolve, reject) =>
    void continueRun(runsDir, first.id, "segue", { getProvider: (p) => all[p], pick: async () => ({ provider: (await pickProvider(all["claude-code"], deps(true)))!, takeover: false }), brief: async (_, text) => text, onDone: resolve, onFail: reject }).catch(reject),
  );
  expect(next).toMatchObject({ provider: "claude-code", continues: first.id, exitCode: 0 });
  expect(used).toEqual(["claude-code", "claude-code"]);
  // Aos 100% a conversa também sai: o caminho de cota esgotada não mudou.
  const full = rec({ limits: limits(1), exitCode: 1, output: "You've hit your 5-hour limit" });
  expect((await pickProvider(claude, { providers: [claude, codex], records: [full], now, continuing: true }))?.id).toBe("codex");
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("aos 100%, a conversa que continua vai para o substituto abaixo de 80%, igual ao despacho novo", async () => {
  const runsDir = await mkdtemp(join(tmpdir(), "quota-soft-full-"));
  dirs.push(runsDir);
  const used: string[] = [];
  const make = (id: string, p: Partial<Provider> = {}) => fake(id, { run: async () => (used.push(id), { text: "ok", exitCode: 0, durationMs: 1, sessionId: `s-${id}` }), ...p });
  const all: Record<string, Provider> = {
    "claude-code": make("claude-code", { run: async () => (used.push("claude-code"), { text: "You've hit your 5-hour limit", exitCode: 1, durationMs: 1, sessionId: "s-claude-code", limits: limits(1, "five_hour", Date.now() + 40 * MIN, Date.now()) }) }),
    codex: make("codex"),
    gemini: make("gemini"),
  };
  const providers = Object.values(all);
  const first = await runAndRecord(runsDir, { agent: "dev", provider: all["claude-code"], mode: "dispatch", task: "t", prompt: "p", cwd: runsDir });
  expect(first.limits?.windows[0].used).toBe(1);
  // codex a 90%, gemini a 10%.
  const records = [first, rec({ id: "c", provider: "codex", limits: limits(0.9, "five_hour", Date.now() + 40 * MIN, Date.now()) }), rec({ id: "g", provider: "gemini", limits: limits(0.1, "five_hour", Date.now() + 40 * MIN, Date.now()) })];
  const deps = (continuing?: boolean) => ({ providers, records, now: Date.now(), continuing });
  expect((await pickProvider(all["claude-code"], deps()))?.id).toBe("gemini");
  const next = await new Promise<RunRecord>((resolve, reject) =>
    void continueRun(runsDir, first.id, "segue", { getProvider: (p) => all[p], pick: async () => ({ provider: (await pickProvider(all["claude-code"], deps(true)))!, takeover: true }), brief: async (_, text) => text, onDone: resolve, onFail: reject }).catch(reject),
  );
  expect(next).toMatchObject({ provider: "gemini", continues: first.id, exitCode: 0 });
  expect(used).toEqual(["claude-code", "gemini"]);
  expect(fetchSpy).not.toHaveBeenCalled();
});
