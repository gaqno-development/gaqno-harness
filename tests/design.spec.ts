import { describe, expect, it } from "vitest";
import { fractionalBar, gradientText, sparkline } from "../src/theme.js";
import { diffLines, initialTuiState, renderTui, type TuiData } from "../src/tui.js";
import type { EpicProgress } from "../src/epics.js";
import type { RunRecord } from "../src/types.js";

describe("fractionalBar (barra suave, precisão de 1/8)", () => {
  it("valores redondos não mudam; frações ganham meio-bloco", () => {
    expect(fractionalBar(4, 8)).toBe("████░░░░");
    expect(fractionalBar(0, 8)).toBe("░░░░░░░░");
    expect(fractionalBar(8, 8)).toBe("████████");
    expect(fractionalBar(4.5, 8)).toBe("████▌░░░");
    expect(fractionalBar(0.5, 4)).toBe("▌░░░");
  });
});

describe("sparkline", () => {
  it("mapeia a série pros blocos verticais", () => {
    expect(sparkline([0, 10])).toBe("▁█");
    expect(sparkline([5, 5, 5])).toBe("███");
    expect(sparkline([])).toBe("");
  });
});

describe("gradientText", () => {
  it("sem cor (testes), devolve o texto puro", () => {
    expect(gradientText("GAQNO")).toBe("GAQNO");
  });
});

describe("diffLines (redraw por diferença — performance)", () => {
  it("só as linhas que mudaram voltam como índices", () => {
    expect(diffLines(["a", "b", "c"], ["a", "B", "c"])).toEqual([1]);
    expect(diffLines(["a"], ["a", "b"])).toEqual([1]);
    expect(diffLines(["a", "b"], ["a"])).toEqual([1]);
    expect(diffLines(["a"], ["a"])).toEqual([]);
  });
});

describe("layout em duas colunas (diagramação)", () => {
  const epic: EpicProgress = {
    epic: { key: "MTPLK-1", summary: "Nova tela de Campanhas", status: "Em desenvolvimento", type: "Epic", category: "indeterminate", created: "2026-12-10T10:00:00.000Z", updated: "2026-12-29T10:00:00.000Z" },
    childrenTotal: 10,
    childrenDone: 3,
  };
  const record: RunRecord = {
    id: "1", agent: "dev", provider: "claude-code", mode: "dispatch", epic: "MTPLK-1", task: "t",
    startedAt: new Date().toISOString(), durationMs: 1000, exitCode: 0, costUsd: 1.5, tokensUsed: 900, output: "",
  };
  const data: TuiData = { records: [record], commits: [], epics: [epic] };

  it("tela larga (150): providers viram painel lateral, na mesma linha da tabela", () => {
    const out = renderTui(data, initialTuiState(), Date.now(), 150);
    const shared = out.split("\n").some((line) => line.includes("MTPLK-1") && line.includes("claude-code"));
    expect(shared).toBe(true);
  });

  it("tela estreita (90): empilha como hoje, providers acima da tabela", () => {
    const out = renderTui(data, initialTuiState(), Date.now(), 90);
    const providerIdx = out.indexOf("claude-code");
    const tableIdx = out.indexOf("Nova tela de Campanhas");
    expect(providerIdx).toBeGreaterThan(-1);
    expect(providerIdx).toBeLessThan(tableIdx);
  });
});
