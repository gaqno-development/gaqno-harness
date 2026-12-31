import { describe, expect, it } from "vitest";
import { agentesPage, ideiasPage, memoriaPage } from "../src/info.js";
import { visibleWidth } from "../src/theme.js";
import { applyKey, initialTuiState, measurePanel, renderTui, type TuiData, type TuiState } from "../src/tui.js";
import { TABS } from "../src/tui/tabs.js";
import type { RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const run = (p: Partial<RunRecord>): RunRecord => ({ id: "r", agent: "dev", provider: "fake", mode: "dispatch", task: "t", epic: "E-1", startedAt: "2026-12-30T11:00:00.000Z", durationMs: 1, exitCode: 0, output: "feito", costUsd: 1, ...p });
const data: TuiData = { records: [], commits: [], info: { ideias: Array.from({ length: 80 }, (_, i) => `linha ${i}.`).join("\n"), memoria: "m", agentes: "a" } };

describe("abas do topo", () => {
  it("Tab percorre todas e volta à primeira; Shift+Tab faz o caminho inverso", () => {
    for (const [key, order] of [["\t", TABS], ["\u001b[Z", [...TABS].reverse()]] as const) {
      let s: TuiState = { ...initialTuiState(), view: order[0].view };
      const seen = order.map(() => {
        const view = s.view;
        s = applyKey(s, key, ["E-1"]).state;
        return view;
      });
      expect(seen).toEqual(order.map((t) => t.view));
      expect(s.view).toBe(order[0].view);
    }
  });
  it("de dentro do épico, Tab conta a partir de Épicos", () => {
    const detail: TuiState = { ...initialTuiState(), view: "detail", detailKey: "E-1" };
    expect(applyKey(detail, "\t", []).state.view).toBe("attention");
    expect(applyKey(detail, "\u001b[Z", []).state.view).toBe("session");
  });
  it("toda aba mostra onde você está e cabe na tela", () => {
    for (const { view, label } of TABS) for (const [w, h] of [[120, 30], [80, 24], [40, 16]] as const) {
      const lines = renderTui(data, measurePanel(data, { ...initialTuiState(), view }, NOW, w, h), NOW, w, h).split("\n");
      expect(lines[0]).toContain(`[${label}]`);
      expect(lines.length).toBeLessThanOrEqual(h);
      for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(w);
    }
  });
  it("texto longo rola, e Esc volta para os épicos", () => {
    let s = measurePanel(data, { ...initialTuiState(), view: "ideias" }, NOW, 100, 24);
    expect(renderTui(data, s, NOW, 100, 24)).not.toContain("linha 79.");
    s = measurePanel(data, applyKey(s, "\u001b[F", []).state, NOW, 100, 24);
    expect(renderTui(data, s, NOW, 100, 24)).toContain("linha 79.");
    expect(applyKey(s, "\u001b", []).state.view).toBe("board");
  });
});

describe("textos das abas", () => {
  it("ideias separa abertas de encerradas, e vazio ensina a registrar", () => {
    const page = ideiasPage([{ titulo: "A", observacao: "x", estado: "feita" }, { titulo: "B", observacao: "y", estado: "nova" }], "/p");
    expect(page.indexOf("**B**")).toBeLessThan(page.indexOf("Encerradas"));
    expect(ideiasPage([], "/p")).toContain("/ideia");
  });
  it("memória diz quem usa cada regra e o que foi entregue", () => {
    const page = memoriaPage({ skills: [{ name: "time", summary: "s" }], agents: [{ name: "dev", skills: ["time"] }], records: [run({ card: "E-11" }), run({ exitCode: 1, output: "quebrou" })], dirs: {}, shared: false, skillsPath: "/s" });
    expect(page).toContain("**time** (dev)");
    expect(page).toContain("no E-11");
    expect(page).not.toContain("quebrou");
  });
  it("agentes mostra quem está livre e quem trabalha, e onde", () => {
    const agent = (name: string) => ({ name, provider: "claude-code", skills: [], prompt: "", file: "" });
    const page = agentesPage([agent("dev"), agent("qa")], [run({ status: "running", card: "E-11" })], "/a");
    expect(page).toMatch(/dev.*trabalhando no E-11/);
    expect(page).toMatch(/qa.*livre/);
  });
});
