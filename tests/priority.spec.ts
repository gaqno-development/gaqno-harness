import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadPriorities, priorityContext, setPriority } from "../src/priority.js";
import { Scheduler } from "../src/scheduler.js";
import { machineContext, overload, parsePressure } from "../src/sysinfo.js";
import { applyKey, initialTuiState, renderTui, type TuiData } from "../src/tui.js";
import { boardKeys } from "../src/tui/board-view.js";
import type { RunRecord } from "../src/types.js";

const rec = (p: Partial<RunRecord> = {}): RunRecord => ({ id: "a", agent: "dev", provider: "fake", mode: "dispatch", task: "t", epic: "E-1", startedAt: "2026-12-30T10:00:00.000Z", durationMs: 1, exitCode: 0, output: "", status: "done", ...p });
const tick = () => new Promise((r) => setTimeout(r, 5));

/** Agentes que só terminam quando o teste manda. */
function office(opts: { max: number; priority?: (e?: string) => number; hold?: () => string | undefined; note?: () => string }) {
  const started: string[] = [];
  const contexts: string[] = [];
  const ends = new Map<string, () => void>();
  const scheduler = new Scheduler({ ...opts, cwd: "/w", run: ({ action }, context, onStart) => (onStart(), started.push(action.epic!), contexts.push(context), new Promise((ok) => ends.set(action.epic!, () => ok(rec({ epic: action.epic }))))) });
  const add = (...epics: string[]) => scheduler.add(epics.map((epic) => ({ action: { agent: "dev", epic, task: "t" }, writes: true, dir: `/w/${epic}` }))).forEach((p) => p.catch(() => {}));
  return { scheduler, started, contexts, add, end: async (epic: string) => (ends.get(epic)!(), await tick()) };
}

it("grava níveis de -2 a 2, o normal sai do arquivo e arquivo quebrado vale vazio", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "prio-")), "x", "prioridades.json");
  await setPriority(path, "E-1", 9);
  expect(await setPriority(path, "E-2", -1)).toEqual({ "E-1": 2, "E-2": -1 });
  expect(await setPriority(path, "E-1", 0)).toEqual({ "E-2": -1 });
  expect(priorityContext({ "E-2": -1, "E-1": 2 })).toContain("E-1 urgente, E-2 baixa");
  await writeFile(path, "{");
  expect(await loadPriorities(path)).toEqual({});
});

it("a vaga vai para o épico mais importante, e no empate para quem chegou antes", async () => {
  const level: Record<string, number> = { C: 1, D: -1 };
  const { started, add, end } = office({ max: 1, priority: (e) => level[e!] ?? 0 });
  add("A", "D", "B", "C");
  await end(started[0]);
  await end(started[1]);
  await end(started[2]);
  expect(started).toEqual(["C", "A", "B", "D"]);
});

it("máquina sobrecarregada segura os próximos, nunca o único, e solta quando alivia", async () => {
  let busy: string | undefined = "carga 90 para 16 núcleos";
  const { scheduler, started, contexts, add, end } = office({ max: 3, hold: () => busy, note: () => "\n\nAVISO" });
  add("A", "B", "C");
  expect(started).toEqual(["A"]);
  expect(contexts[0]).toContain("AVISO");
  expect(scheduler.waiting()[0].why).toBe("espera a máquina aliviar: carga 90 para 16 núcleos");
  await end("A");
  expect(started).toEqual(["A", "B"]); // com ninguém trabalhando, um sempre entra
  busy = undefined;
  scheduler.poke();
  expect(started).toEqual(["A", "B", "C"]);
});

it("sobrecarga é medida pela espera de disco e CPU, ou pela memória; carga média só sem PSI", () => {
  const psi = "some avg10=88.39 avg60=85.80 avg300=85.80 total=1\nfull avg10=81.04 avg60=75.12 avg300=74.03 total=1\n";
  expect(parsePressure(psi, "full")).toBeCloseTo(0.7512);
  expect(parsePressure("", "some")).toBeUndefined();
  const info = { cores: 16, load1: 100, totalGb: 24, usedGb: 12, cpuWait: 0.02, ioWait: 0.1 };
  expect(overload(info)).toBeUndefined(); // carga alta, mas ninguém esperando
  expect(overload({ ...info, ioWait: 0.75 })).toBe("disco travado 75% do tempo");
  expect(overload({ ...info, cpuWait: 0.8 })).toContain("fila de CPU 80%");
  expect(overload({ ...info, usedGb: 23 })).toContain("memória em 96%");
  expect(overload({ ...info, cpuWait: undefined, ioWait: undefined })).toBe("carga 100 para 16 núcleos");
  expect(machineContext(info)).toBe("");
  expect(machineContext({ ...info, ioWait: 0.75 })).toContain("Prefira sequência");
});

it("+ e - pedem a mudança na lista, e a prioridade vem antes da coluna ordenada", () => {
  const data: TuiData = { records: [rec(), rec({ id: "b", epic: "E-2", startedAt: "2026-12-30T09:00:00.000Z" })], commits: [], priorities: { "E-2": 1 } };
  const state = initialTuiState();
  expect(boardKeys(data, state)).toEqual(["E-2", "E-1"]);
  expect(boardKeys({ ...data, priorities: {} }, state)).toEqual(["E-1", "E-2"]);
  expect(renderTui(data, state, Date.parse("2026-12-30T12:00:00.000Z"), 160, 40)).toMatch(/E-2 +▲ E-2/);
  expect(applyKey(state, "+", ["E-2", "E-1"])).toMatchObject({ rank: { key: "E-2", step: 1 }, state: { selectedKey: "E-2" } });
  expect(applyKey(state, "-", ["E-2"]).rank).toEqual({ key: "E-2", step: -1 });
  expect(applyKey({ ...state, view: "detail", detailKey: "E-1" }, "+", ["E-1"]).rank).toBeUndefined();
});
