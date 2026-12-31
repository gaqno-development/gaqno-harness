import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Coordinators } from "../src/coordinator.js";
import { openPending, pendingMessage, takePending } from "../src/pending.js";
import { writeRecord } from "../src/record-file.js";
import { Scheduler } from "../src/scheduler.js";
import type { RunRecord } from "../src/types.js";

const DAY = 86_400_000;
const epics = { "E-1": { waiting: [{ agent: "qa", card: "E-2", task: "testar a prévia" }], news: ["o revisor aprovou o E-3"] } };
const rec: RunRecord = { id: "a", agent: "dev", provider: "fake", mode: "dispatch", task: "t", epic: "E-1", startedAt: "2026-12-30T10:00:00.000Z", durationMs: 1, exitCode: 0, output: "", status: "done" };
const dir = () => mkdtemp(join(tmpdir(), "pending-"));
/** Faz o arquivo parecer de uma janela que já morreu. */
const orphan = async (d: string, change: object = {}) => {
  const [name] = await readdir(d);
  const file = JSON.parse(await readFile(join(d, name), "utf8"));
  await writeFile(join(d, name), JSON.stringify({ ...file, pid: 2 ** 22 - 1, start: "1", ...change }));
};

it("o que a janela fechada deixou é entregue uma vez só", async () => {
  const d = await dir();
  openPending(d).save(epics);
  expect(await takePending(d, Date.now(), DAY)).toEqual({}); // a dona ainda está aberta
  await orphan(d);
  expect(await takePending(d, Date.now(), DAY)).toEqual(epics);
  expect(await takePending(d, Date.now(), DAY)).toEqual({});
});

it("fila vazia apaga o arquivo; velho e quebrado são descartados; saindo, vale o último retrato", async () => {
  const d = await dir();
  const store = openPending(d);
  store.save(epics);
  store.save({});
  expect(await readdir(d)).toEqual([]);
  store.save(epics);
  store.freeze();
  store.save({});
  expect(await readdir(d)).toHaveLength(1);
  await orphan(d, { at: Date.now() - 2 * DAY });
  await writeFile(join(d, "7.json"), "{quebrado");
  expect(await takePending(d, Date.now(), DAY)).toEqual({});
  expect(await readdir(d)).toEqual([]);
});

it("a mensagem traz quem não começou e o que não foi lido", () => {
  expect(pendingMessage(epics["E-1"])).toMatch(/NÃO começaram[\s\S]*- qa no E-2: testar a prévia[\s\S]*ainda não tinha recebido:\no revisor aprovou o E-3/);
});

it("ao sair, a vaga de quem foi encerrado não chama o próximo da fila", async () => {
  const started: string[] = [];
  let end = () => {};
  const scheduler = new Scheduler({ max: 1, cwd: "/w", run: async ({ action }, _, onStart) => (onStart(), started.push(action.task), await new Promise<void>((ok) => (end = ok)), rec) });
  scheduler.add(["um", "dois"].map((task) => ({ action: { agent: "dev", epic: "E-1", task }, writes: true }))).forEach((p) => p.catch(() => {}));
  scheduler.close();
  end();
  await scheduler.idle();
  expect(started).toEqual(["um"]);
  expect(scheduler.waiting().map((w) => w.task)).toEqual(["dois"]);
});

it("notícia guardada enquanto o time trabalha aparece como não lida, e some quando é lida", async () => {
  let active = true;
  const team = new Coordinators({ maxTurns: 3, active: () => active, plan: async () => [], report: () => {}, turn: async (_, __, ___, onStart) => (onStart(), { record: rec, raw: "" }) });
  team.news("E-1", "o revisor aprovou", false);
  expect(team.unread()).toEqual([{ epic: "E-1", news: ["o revisor aprovou"] }]);
  active = false;
  team.news("E-1", "o qa acabou", false);
  await team.idle();
  expect(team.unread()).toEqual([]);
});

it("registro é trocado inteiro: quem lê no meio nunca vê arquivo vazio, e vale a última gravação", async () => {
  const path = join(await dir(), "a.json");
  await writeRecord(path, { n: 0 });
  const writes = Array.from({ length: 50 }, (_, i) => writeRecord(path, { n: i + 1, pad: "x".repeat(20_000) }));
  for (let i = 0; i < 20; i++) expect(JSON.parse(await readFile(path, "utf8")).n).toBeGreaterThanOrEqual(0);
  await Promise.all(writes);
  expect(JSON.parse(await readFile(path, "utf8")).n).toBe(50);
  expect(await readdir(join(path, ".."))).toEqual(["a.json"]);
});
