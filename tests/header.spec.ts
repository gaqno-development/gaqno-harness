import { expect, it } from "vitest";
import { visibleWidth } from "../src/theme.js";
import { initialTuiState, measurePanel, renderTui, type TuiData } from "../src/tui.js";
import { LOGO_ROWS } from "../src/tui/header.js";
import { TABS } from "../src/tui/tabs.js";
import type { RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const run: RunRecord = { id: "r", agent: "dev", provider: "fake", mode: "dispatch", task: "t", epic: "E-1", startedAt: "2026-12-30T11:59:00.000Z", updatedAt: "2026-12-30T11:59:59.000Z", durationMs: 1, exitCode: 0, output: "", status: "running", costUsd: 1, tokensUsed: 500 };
const data: TuiData = { records: [run], commits: ["abc feat"], info: { memoria: "a", agentes: "a" } };
const show = (view: (typeof TABS)[number]["view"], w: number, h: number) => renderTui(data, measurePanel(data, { ...initialTuiState(), view }, NOW, w, h), NOW, w, h).split("\n");

it("as letras do logo alinham nas três linhas", () => {
  for (const key of ["brand", "name"] as const) expect(new Set(LOGO_ROWS.map((r) => r[key].length)).size).toBe(1);
});

it("tela grande: logo, situação e abas em toda aba, sem passar da tela", () => {
  for (const { view, label } of TABS) for (const [w, h] of [[160, 45], [101, 32]] as const) {
    const lines = show(view, w, h);
    expect(lines[0]).toContain(LOGO_ROWS[0].name);
    expect(lines[1]).toContain("1 agente trabalhando");
    expect(lines[4]).toContain(`[${label}]`);
    expect(lines.length).toBeLessThanOrEqual(h);
    for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(w);
  }
});

it("tela pequena: volta à linha única", () => {
  for (const { view, label } of TABS) expect(show(view, 90, 45)[0]).toContain(`[${label}]`);
  expect(show("board", 160, 31)[0]).toContain("[Épicos]");
});

it("o consumo aparece uma vez só", () => {
  const times = (w: number, h: number) => show("board", w, h).join("\n").split("500 tok").length - 1;
  expect([times(160, 45), times(160, 24), times(90, 45), times(80, 24)]).toEqual([1, 1, 1, 1]);
});
