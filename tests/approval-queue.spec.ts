import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessRun } from "../src/contract.js";
import type { EpicProgress } from "../src/epics.js";
import { TraceStore } from "../src/trace.js";
import { applyKey, attentionItems, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";
import { approvalQueue } from "../src/tui/attention.js";
import { renderBoardView } from "../src/tui/board-view.js";
import { decideRun } from "../src/tui/detail-data.js";
import { applyDetailKey } from "../src/tui/detail-state.js";

const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const issue = (key: string, summary: string) => ({ key, summary, status: "Em andamento", type: "Tarefa", category: "indeterminate" });
const waiting = (runId: string, itemKey: string, agent: string, min: number): HarnessRun => ({
  runId,
  itemKey,
  title: `entrega de ${itemKey}`,
  agent,
  state: "waiting_approval",
  attempt: 1,
  maxAttempts: 3,
  budgetTokens: 0,
  usedTokens: 0,
  usedCostUsd: 0,
  steps: [],
  diff: "1 arquivo",
  createdAt: ago(min + 5),
  updatedAt: ago(min),
});

const epics: EpicProgress[] = [
  { epic: issue("E-A", "Épico A"), childrenTotal: 2, childrenDone: 0, children: [issue("A-1", "um"), issue("A-2", "dois")] },
  { epic: issue("E-B", "Épico B"), childrenTotal: 0, childrenDone: 0 },
];

describe("fila de aprovação no topo do board (KAN-20)", () => {
  let home: string;
  let store: TraceStore;
  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), "kan20-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("HARNESS_BOARD", "");
    store = new TraceStore(join(home, ".harness", "v2-runs"), join(home, ".harness", "traces"));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(ago(30)));
    await store.save(waiting("run-a", "A-2", "dev", 30));
    vi.setSystemTime(Date.parse(ago(10)));
    await store.save(waiting("run-b", "E-B", "qa", 10));
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  const dataFrom = async (): Promise<TuiData> => ({ records: [], commits: [], epics, v2runs: await store.list(), budgets: {} });
  const board = (): TuiState => ({ ...initialTuiState(), view: "board" });
  const counter = (data: TuiData) => renderTui(data, { ...initialTuiState(), view: "attention" }, NOW, 160, 40).match(/\[Atenção (\d+)\]/)?.[1];
  const commit = vi.fn(async () => ["commit abc123"]);

  it("junta os runs dos dois épicos, sai quem é decidido, e o contador da Atenção acompanha", async () => {
    let data = await dataFrom();
    const queue = approvalQueue(attentionItems(data, NOW));
    expect(queue.map((i) => [i.epicKey, i.card, i.agent])).toEqual([
      ["E-A", "A-2", "dev"],
      ["E-B", undefined, "qa"],
    ]);
    const out = renderBoardView(data, board(), NOW, 160, 40);
    expect(out).toContain("ESPERANDO A SUA APROVAÇÃO");
    expect(out).toMatch(/❯ E-A\s+A-2\s+dev\s+há 30min\s+entrega de A-2/);
    expect(out).toMatch(/E-B\s+—\s+qa\s+há 10min\s+entrega de E-B/);
    expect(counter(data)).toBe("2");

    const keys = ["E-A", "E-B"];
    const opened = applyKey(board(), "a", keys, { approvals: queue }).state;
    expect(opened).toMatchObject({ view: "detail", detailKey: "E-A", detailUi: { tab: 2, runId: "run-a", prompt: { action: "approve", stage: "confirm" } } });
    const confirmed = applyDetailKey(opened, "s", data, { max: 0, page: 1 });
    expect(confirmed?.decide).toEqual({ runId: "run-a", decision: "approve" });
    await decideRun(confirmed!.decide!, { store, commit });
    expect(commit).toHaveBeenCalledTimes(1);

    data = await dataFrom();
    expect(approvalQueue(attentionItems(data, NOW)).map((i) => i.id)).toEqual(["run-b"]);
    expect(renderBoardView(data, board(), NOW, 160, 40)).not.toContain("entrega de A-2");
    expect(counter(data)).toBe("1");

    const rejecting = applyKey(board(), "n", keys, { approvals: approvalQueue(attentionItems(data, NOW)) }).state;
    expect(rejecting.detailUi?.prompt).toMatchObject({ action: "reject", stage: "reason" });
    let state = rejecting;
    for (const key of [..."sem teste", "\r"]) state = applyDetailKey(state, key, data, { max: 0, page: 1 })!.state;
    const rejected = applyDetailKey(state, "s", data, { max: 0, page: 1 });
    expect(rejected?.decide).toEqual({ runId: "run-b", decision: "reject", reason: "sem teste" });
    await decideRun(rejected!.decide!, { store, commit });

    data = await dataFrom();
    expect((await store.load("run-b"))?.state).toBe("failed");
    expect(attentionItems(data, NOW)).toEqual([]);
    expect(renderBoardView(data, board(), NOW, 160, 40)).not.toContain("ESPERANDO A SUA APROVAÇÃO");
    expect(counter(data)).toBeUndefined();
  });

  it("o contador da aba Atenção e o da fila no topo são o tamanho da mesma lista", async () => {
    const data = await dataFrom();
    const items = attentionItems(data, NOW);
    const queue = approvalQueue(items);
    expect(queue).toHaveLength(2);
    expect(items).toHaveLength(queue.length);
    expect(counter(data)).toBe(String(queue.length));
    expect(renderBoardView(data, board(), NOW, 160, 40).match(/ESPERANDO A SUA APROVAÇÃO \((\d+)\)/)?.[1]).toBe(String(queue.length));
  });

  it("outros tipos de atenção entram no contador da aba sem aumentar a fila do topo", async () => {
    const data = await dataFrom();
    data.questions = [{ id: "q1", key: "E-A", text: "Posso seguir com o plano?", ts: ago(2) }];
    const items = attentionItems(data, NOW);
    const queue = approvalQueue(items);
    expect(items).toHaveLength(3);
    expect(queue).toHaveLength(2);
    const tab = renderTui(data, { ...initialTuiState(), view: "attention" }, NOW, 160, 40);
    expect(tab.match(/\[Atenção (\d+)\]/)?.[1]).toBe(String(items.length));
    expect(tab).toContain("ESPERANDO A SUA APROVAÇÃO (2)");
    expect(tab).toContain("O MAESTRO PERGUNTOU (1)");
    expect(renderBoardView(data, board(), NOW, 160, 40).match(/ESPERANDO A SUA APROVAÇÃO \((\d+)\)/)?.[1]).toBe(String(queue.length));
  });

  it("sem nada esperando, a e n só avisam", () => {
    const { state } = applyKey(board(), "a", ["E-A"], { approvals: [] });
    expect(state).toMatchObject({ view: "board", notice: "Nenhum run esperando a sua aprovação." });
  });
});
