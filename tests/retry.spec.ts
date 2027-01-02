import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { spawnCapture } from "../src/providers.js";
import { withRetries } from "../src/retry.js";
import { continueRun } from "../src/tui/session-data.js";
import { runAndRecord } from "../src/run.js";
import { attentionItems } from "../src/tui/attention.js";
import { initialTuiState, renderTui } from "../src/tui.js";
import { flowLines } from "../src/tui/flow-view.js";
import { TIMED_OUT_EXIT, type Provider, type RunRecord } from "../src/types.js";

const rec = (p: Partial<RunRecord> = {}): RunRecord => ({ id: "r0", agent: "dev", provider: "claude-code", mode: "dispatch", task: "t", epic: "E-1", startedAt: "2026-12-30T10:00:00.000Z", durationMs: 1, exitCode: 1, output: "caiu", status: "done", ...p });

function setup(results: Partial<RunRecord>[], taken = false) {
  const said: string[] = [];
  const marks: (number | undefined)[] = [];
  let n = 0;
  return {
    said,
    marks,
    deps: {
      max: 5,
      delayMs: 0,
      resume: async (_: RunRecord, message: string) => (said.push(message), rec({ id: `r${++n}`, ...(results[n - 1] ?? {}) })),
      mark: async (_: RunRecord, retry: RunRecord["retry"]) => void marks.push(retry?.n),
      taken: async () => taken,
    },
  };
}

it("retoma até concluir, e diz ao agente se foi o prazo ou um erro", async () => {
  const h = setup([{ exitCode: 1 }, { exitCode: 0, output: "pronto" }]);
  expect(await withRetries(rec({ exitCode: TIMED_OUT_EXIT }), h.deps)).toMatchObject({ id: "r2", output: "pronto" });
  expect(h.said[0]).toMatch(/prazo de 30 minutos[\s\S]*sem recomeçar/);
  expect(h.said[1]).toMatch(/caiu \(exit 1\)/);
  expect(h.marks).toEqual([1, undefined, 2, undefined]);
});

it("para na quinta e devolve a falha", async () => {
  const h = setup([]);
  expect(await withRetries(rec(), h.deps)).toMatchObject({ id: "r5", exitCode: 1 });
  expect(h.said).toHaveLength(5);
});

it.each([
  ["quem concluiu", { exitCode: 0 }],
  ["quem foi cancelado", { status: "cancelled" as const }],
  ["quem ficou sem cota", { output: "You've hit your limit · resets 3am" }],
])("não retoma %s", async (_, p) => {
  const h = setup([]);
  await withRetries(rec(p), h.deps);
  expect(h.said).toHaveLength(0);
});

it("sai da frente quando a pessoa continuou a conversa, e não prende a fila se a retomada quebra", async () => {
  const h = setup([], true);
  expect(await withRetries(rec(), h.deps)).toMatchObject({ status: "cancelled" });
  expect(h.said).toHaveLength(0);
  const broken = { ...setup([]).deps, resume: async () => Promise.reject(new Error("sem sessão")) };
  expect((await withRetries(rec(), broken)).output).toMatch(/não deu para retomar: sem sessão/);
});

it("retomada que quebra depois de nascer avisa quem espera", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retry-"));
  const provider = (run: Provider["run"]): Provider => ({ id: "claude-code", resumable: true, available: async () => ({ ok: true, detail: "" }), run });
  const first = await runAndRecord(dir, { agent: "dev", provider: provider(async () => ({ text: "x", exitCode: 1, durationMs: 1, sessionId: "s" })), mode: "run", task: "t", prompt: "t", cwd: dir });
  const failure = await new Promise<Error>((resolve) => {
    void continueRun(dir, first.id, "segue", { getProvider: () => provider(async () => Promise.reject(new Error("rede"))), onFail: resolve }).catch(() => {});
  });
  expect(failure.message).toBe("rede");
});

it("cortado pelo prazo não passa por concluído, mesmo saindo com 0", async () => {
  const cut = await spawnCapture("sh", ["-c", 'trap "exit 0" TERM; sleep 5 & wait'], process.cwd(), 200);
  expect(cut.code).toBe(TIMED_OUT_EXIT);
  expect((await spawnCapture("sh", ["-c", "exit 0"], process.cwd(), 5_000)).code).toBe(0);
});

it("enquanto espera a vez, a tela conta e a Atenção não cobra; esgotou, cobra", () => {
  const now = Date.parse("2026-12-30T10:31:00.000Z");
  const waiting = rec({ exitCode: TIMED_OUT_EXIT, retry: { at: now + 42_000, n: 2, max: 5 } });
  expect(attentionItems({ records: [waiting] }, now)).toEqual([]);
  expect(flowLines({ title: "E-1", runs: [waiting], maestroBusy: false, now, frame: 0 }, 120, 40).join("\n")).toMatch(/↻[\s\S]*retoma em 42s \(2\/5\)/);
  expect(attentionItems({ records: [waiting, rec({ id: "r1", continues: "r0", exitCode: 0 })] }, now + 60_000)).toEqual([]);
  expect(attentionItems({ records: [rec()] }, now)).toHaveLength(1);
});

it("no card, a contagem toma o lugar do pedido de cobrança", () => {
  const now = Date.parse("2026-12-30T10:31:00.000Z");
  const child = { key: "E-2", summary: "Filha", status: "Em andamento", type: "Story", category: "indeterminate" as const };
  const show = (retry: RunRecord["retry"]) => {
    const records = [rec({ card: "E-2", exitCode: TIMED_OUT_EXIT, durationMs: 1_800_000, retry })];
    return renderTui({ records, commits: [], detail: { children: [child], v2runs: [], events: [] } } as never, { ...initialTuiState(), view: "detail", detailKey: "E-1" }, now, 160, 40);
  };
  expect(show({ at: now + 42_000, n: 2, max: 5 })).toMatch(/cortado pelo prazo após[\s\S]*retoma em 42s \(2\/5\)/);
  expect(show({ at: now + 42_000, n: 2, max: 5 })).not.toContain("cobra o Maestro");
  expect(show(undefined)).toContain("cobra o Maestro");
});
