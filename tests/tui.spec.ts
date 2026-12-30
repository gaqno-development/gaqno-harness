import { describe, expect, it } from "vitest";
import { applyKey, initialTuiState, progressBar, renderTui } from "../src/tui.js";
import type { RunRecord } from "../src/types.js";

const keys = ["GAQ-1", "GAQ-2", "GAQ-3"];

describe("applyKey", () => {
  it("j/k e setas navegam sem passar das pontas", () => {
    let s = initialTuiState();
    s = applyKey(s, "j", keys).state;
    s = applyKey(s, "j", keys).state;
    s = applyKey(s, "j", keys).state;
    expect(s.selected).toBe(2);
    s = applyKey(s, "k", keys).state;
    expect(s.selected).toBe(1);
    s = applyKey(s, "\u001b[A", keys).state;
    expect(s.selected).toBe(0);
  });

  it("Enter expande e recolhe; p pausa; ? ajuda; r pede refresh; q sai", () => {
    let s = initialTuiState();
    s = applyKey(s, "\r", keys).state;
    expect(s.expanded.has("GAQ-1")).toBe(true);
    s = applyKey(s, "\r", keys).state;
    expect(s.expanded.has("GAQ-1")).toBe(false);
    expect(applyKey(s, "p", keys).state.paused).toBe(true);
    expect(applyKey(s, "?", keys).state.help).toBe(true);
    expect(applyKey(s, "r", keys).refresh).toBe(true);
    expect(applyKey(s, "q", keys).state.quit).toBe(true);
    expect(applyKey(s, "\u0003", keys).state.quit).toBe(true);
  });
});

describe("progressBar e renderTui", () => {
  const record = (partial: Partial<RunRecord>): RunRecord => ({
    id: "x", agent: "dev", provider: "fake", mode: "dispatch", task: "tarefa longa",
    startedAt: "2026-12-30T00:00:00.000Z", durationMs: 2000, exitCode: 0, output: "", ...partial,
  });

  it("barra proporcional, com teto e piso", () => {
    expect(progressBar(0, 4, 8)).toBe("░░░░░░░░");
    expect(progressBar(4, 4, 8)).toBe("████████");
    expect(progressBar(1, 2, 8)).toBe("████░░░░");
    expect(progressBar(0, 0, 8)).toBe("░░░░░░░░");
  });

  it("renderiza épico expandido com run rodando e spinner", () => {
    const records = [
      record({ epic: "GAQ-1" }),
      record({ epic: "GAQ-1", status: "running", exitCode: 0, startedAt: new Date(Date.now() - 5_000).toISOString() }),
    ];
    const state = { ...initialTuiState(), expanded: new Set(["GAQ-1"]), frame: 0 };
    const out = renderTui(records, [], state, Date.now());
    expect(out).toContain("GAQ-1");
    expect(out).toContain("1/2 ok");
    expect(out).toContain("rodando");
    expect(out).toContain("● ok");
  });
});
