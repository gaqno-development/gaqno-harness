import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { Coordinators } from "../src/coordinator.js";
import { processStart } from "../src/children.js";
import { closeOrphans, coordinatorRoot, interruptedRuns, reopenMessage } from "../src/reopen.js";
import { cancelRunById, runAndRecord, shutdownRuns } from "../src/run.js";
import { Scheduler } from "../src/scheduler.js";
import type { Provider, RunRecord } from "../src/types.js";

const now = Date.parse("2026-12-30T12:00:00.000Z");
const rec = (p: Partial<RunRecord> = {}): RunRecord => ({ id: "a", agent: "dev", provider: "claude-code", mode: "dispatch", task: "t", epic: "E-1", card: "E-2", startedAt: "2026-12-30T10:00:00.000Z", updatedAt: "2026-12-30T10:20:00.000Z", durationMs: 1, exitCode: 0, output: "", status: "cancelled", cancelled: true, interrupted: true, ...p });
const ids = (...records: RunRecord[]) => interruptedRuns(records, now).map((i) => i.root);
const dead = { pid: 2 ** 22 - 1, pidStart: "1" };

it("volta quem parou no fechamento, quem ficou órfão e quem esperava nova tentativa", () => {
  expect(ids(rec())).toEqual(["a"]);
  expect(ids(rec({ status: "running", cancelled: undefined, interrupted: undefined, ...dead }))).toEqual(["a"]);
  expect(ids(rec({ status: "done", exitCode: 124, cancelled: undefined, interrupted: undefined, retry: { at: 1, n: 1, max: 5 }, ...dead }))).toEqual(["a"]);
  expect(ids(rec({ agent: "coordenador", mode: "run", card: undefined }))).toEqual(["a"]);
});

it("retoma pela raiz, e só quando o último da conversa foi interrompido", () => {
  const second = rec({ id: "b", continues: "a", startedAt: "2026-12-30T11:00:00.000Z", updatedAt: "2026-12-30T11:05:00.000Z" });
  expect(interruptedRuns([rec(), second], now)).toMatchObject([{ root: "a", last: { id: "b" } }]);
  expect(ids(rec(), { ...second, status: "done", cancelled: undefined, interrupted: undefined })).toEqual([]);
});

it.each([
  ["cancelado pela pessoa", rec({ interrupted: undefined })],
  ["concluído", rec({ status: "done", cancelled: undefined, interrupted: undefined })],
  ["vivo em outra janela", rec({ status: "running", cancelled: undefined, interrupted: undefined, pid: process.ppid, pidStart: processStart(process.ppid) })],
  ["já assumido por outra janela", rec({ resumer: { pid: process.ppid, start: processStart(process.ppid)! } })],
  ["velho", rec({ startedAt: "2026-12-29T10:00:00.000Z", updatedAt: "2026-12-29T10:20:00.000Z" })],
  ["fora de épico", rec({ epic: undefined })],
])("não volta quem está %s", (_, r) => expect(ids(r)).toEqual([]));

it("substituído no mesmo card não volta; dois que andavam juntos voltam os dois", () => {
  expect(ids(rec(), rec({ id: "b", startedAt: "2026-12-30T10:30:00.000Z", updatedAt: "2026-12-30T10:40:00.000Z", interrupted: undefined, status: "done", cancelled: undefined }))).toEqual([]);
  expect(ids(rec(), rec({ id: "b", startedAt: "2026-12-30T10:05:00.000Z" }))).toEqual(["a", "b"]);
});

it("fechar marca interrompido; cancelar, não", async () => {
  const dir = await mkdtemp(join(tmpdir(), "reopen-"));
  const provider: Provider = { id: "fake", available: async () => ({ ok: true, detail: "" }), run: (input) => new Promise((resolve) => input.onChild?.(() => resolve({ text: "parcial", exitCode: 1, durationMs: 1 }))) };
  const start = (agent: string) => runAndRecord(dir, { agent, provider, mode: "dispatch", task: "t", prompt: "t", cwd: dir });
  const first = start("um");
  const id = await vi.waitFor(async () => (await readdir(dir)).find((f) => f.endsWith("-um.json"))!.replace(".json", ""));
  await vi.waitFor(async () => expect(await readFile(join(dir, `${id}.json`), "utf8")).toContain("running"));
  await cancelRunById(dir, id);
  expect((await first).interrupted).toBeUndefined();
  const second = start("dois");
  await vi.waitFor(async () => expect((await readdir(dir)).some((f) => f.endsWith("-dois.json"))).toBe(true));
  await shutdownRuns();
  const closed = await second;
  expect(closed).toMatchObject({ interrupted: true, status: "cancelled" });
  expect(closed.output).toContain("o harness fechou");
});

it("a conversa retomada chega ao trabalho, e a notícia cai no coordenador que já existia", async () => {
  const seen: (string | undefined)[] = [];
  const scheduler = new Scheduler({ max: 1, cwd: "/w", run: async (job, _, onStart) => (onStart(), seen.push(job.resume), rec({ status: "done", cancelled: undefined })) });
  await Promise.all(scheduler.add([{ action: { agent: "dev", epic: "E-1", task: "t" }, writes: true, resume: "raiz" }]));
  await scheduler.idle();
  expect(seen).toEqual(["raiz"]);

  const turns: [string, string | undefined][] = [];
  const team = new Coordinators({ maxTurns: 3, active: () => false, plan: async () => [], report: () => {}, turn: async (_, message, root, onStart) => (onStart(), turns.push([message, root]), { record: rec({ id: "novo", status: "done", cancelled: undefined }), raw: "" }) });
  team.adopt("E-1", "conversa-antiga");
  expect(team.leads("E-1")).toBe(true);
  team.news("E-1", "dev terminou", false);
  await team.idle();
  expect(turns).toEqual([["dev terminou", "conversa-antiga"]]);
});

it("acha a conversa mais recente do coordenador e diz quem já voltou", () => {
  const c = (id: string, startedAt: string, p: Partial<RunRecord> = {}) => rec({ id, agent: "coordenador", card: undefined, startedAt, ...p });
  expect(coordinatorRoot([c("x", "2026-12-30T09:00:00.000Z"), c("y", "2026-12-30T10:00:00.000Z"), c("x2", "2026-12-30T11:00:00.000Z", { continues: "x" })], "E-1")).toBe("x");
  expect(coordinatorRoot([rec()], "E-1")).toBeUndefined();
  expect(reopenMessage(["dev no E-2"])).toMatch(/sem recomeçar[\s\S]*não despache de novo: dev no E-2/);
});

it("órfão que não volta é fechado; quem volta e quem tem dono vivo ficam como estão", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orfao-"));
  const running = { status: "running" as const, cancelled: undefined, interrupted: undefined };
  const replaced = rec({ id: "velho", ...running, ...dead });
  const next = rec({ id: "novo", status: "done", cancelled: undefined, interrupted: undefined, startedAt: "2026-12-30T11:00:00.000Z" });
  const back = rec({ id: "volta", card: "E-3", ...running, ...dead });
  const alive = rec({ id: "vivo", card: "E-4", ...running, pid: process.ppid, pidStart: processStart(process.ppid) });
  const all = [replaced, next, back, alive];
  for (const r of all) await writeFile(join(dir, `${r.id}.json`), JSON.stringify(r));
  const found = interruptedRuns(all, now);
  expect(found.map((i) => i.last.id)).toEqual(["volta"]);
  expect(await closeOrphans(dir, all, found)).toBe(1);
  const status = async (id: string) => JSON.parse(await readFile(join(dir, `${id}.json`), "utf8")).status;
  expect(await Promise.all(["velho", "volta", "vivo"].map(status))).toEqual(["cancelled", "running", "running"]);
  expect((await readdir(dir)).filter((f) => !f.endsWith(".json"))).toEqual([]);
});
