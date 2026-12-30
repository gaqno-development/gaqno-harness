import { describe, expect, it } from "vitest";
import { boardRows, sortRows } from "../src/board.js";
import type { EpicProgress } from "../src/epics.js";
import type { RunRecord } from "../src/types.js";
import { providerUsage, renderProviderUsage } from "../src/usage.js";

const record = (partial: Partial<RunRecord>): RunRecord => ({
  id: "x",
  agent: "dev",
  provider: "claude-code",
  mode: "dispatch",
  task: "t",
  startedAt: "2026-12-30T10:00:00.000Z",
  durationMs: 60_000,
  exitCode: 0,
  output: "",
  ...partial,
});

const epic = (partial: Partial<EpicProgress["epic"]> & Partial<EpicProgress>): EpicProgress => ({
  epic: {
    key: "MTPLK-1",
    summary: "Nova tela de Campanhas",
    status: "Em desenvolvimento",
    type: "Epic",
    category: "indeterminate",
    created: "2026-12-10T10:00:00.000Z",
    updated: "2026-12-29T10:00:00.000Z",
    ...partial,
  },
  childrenTotal: partial.childrenTotal ?? 10,
  childrenDone: partial.childrenDone ?? 3,
  eta: partial.eta,
});

describe("boardRows (a linha de cada épico: nome, agentes, custo)", () => {
  it("épico do tracker ganha nome, progresso das filhas e os agentes/custos dos runs", () => {
    const rows = boardRows(
      [
        record({ epic: "MTPLK-1", agent: "clara", costUsd: 0.5, tokensUsed: 1000 }),
        record({ epic: "MTPLK-1", agent: "rafa", status: "running", costUsd: 0.25, tokensUsed: 500, startedAt: "2026-12-30T11:00:00.000Z" }),
      ],
      [epic({})],
    );
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.name).toBe("Nova tela de Campanhas");
    expect(row.done).toBe(3);
    expect(row.total).toBe(10);
    expect(row.agentsRunning).toEqual(["rafa"]);
    expect(row.agentsUsed).toEqual(expect.arrayContaining(["clara", "rafa"]));
    expect(row.costUsd).toBeCloseTo(0.75);
    expect(row.tokens).toBe(1500);
    expect(row.lastActivity).toBe("2026-12-30T11:00:00.000Z");
  });

  it("grupo só local vira linha com o progresso dos runs", () => {
    const rows = boardRows([record({ epic: "LOCAL-1" }), record({ epic: "LOCAL-1", exitCode: 1 })], []);
    expect(rows[0].done).toBe(1);
    expect(rows[0].total).toBe(2);
  });
});

describe("sortRows (as colunas que ordenam)", () => {
  const rows = boardRows(
    [
      record({ epic: "A", costUsd: 1 }),
      record({ epic: "B", costUsd: 5, startedAt: "2026-12-30T12:00:00.000Z" }),
      record({ epic: "C", costUsd: 3 }),
    ],
    [],
  );
  it("ordena por custo, atividade e nome, nos dois sentidos", () => {
    expect(sortRows(rows, "cost", -1).map((r) => r.key)).toEqual(["B", "C", "A"]);
    expect(sortRows(rows, "cost", 1).map((r) => r.key)).toEqual(["A", "C", "B"]);
    expect(sortRows(rows, "activity", -1)[0].key).toBe("B");
    expect(sortRows(rows, "name", 1).map((r) => r.key)).toEqual(["A", "B", "C"]);
  });
});

describe("providerUsage (consumo por provider na janela de 5h)", () => {
  const now = Date.parse("2026-12-30T15:00:00.000Z");
  it("soma custo, tokens, runs e tempo só dentro da janela", () => {
    const usage = providerUsage(
      [
        record({ provider: "claude-code", costUsd: 1.5, tokensUsed: 2000, startedAt: "2026-12-30T13:00:00.000Z" }),
        record({ provider: "claude-code", costUsd: 0.5, tokensUsed: 1000, startedAt: "2026-12-30T14:00:00.000Z" }),
        record({ provider: "codex", costUsd: 9, tokensUsed: 9000, startedAt: "2026-12-30T08:00:00.000Z" }), // 7h atrás: fora
      ],
      now,
    );
    expect(usage.get("claude-code")).toMatchObject({ runs: 2, costUsd: 2, tokens: 3000 });
    expect(usage.has("codex")).toBe(false);
    const out = renderProviderUsage(usage, { "claude-code": { costUsd: 4 } });
    expect(out).toContain("claude-code");
    expect(out).toContain("$2.00");
    expect(out).toContain("limite $4.00");
  });
});
