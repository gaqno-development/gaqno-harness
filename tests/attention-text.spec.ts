import { describe, expect, it } from "vitest";
import { visibleWidth } from "../src/theme.js";
import { applyKey, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";
import { attentionScroll } from "../src/tui/attention.js";
import type { RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const ts = "2026-12-30T11:50:00.000Z";
const words = (n: number, tag = "p") => Array.from({ length: n }, (_, i) => `${tag}${i + 1}`).join(" ");
const ask = (id: string, text: string) => ({ id, text, key: "E-1", ts });
const view = (at = 0): TuiState => ({ ...initialTuiState(), view: "attention", attentionSelected: at });
const shown = (data: TuiData, state: TuiState, width: number, height: number) => renderTui(data, state, NOW, width, height);
const has = (out: string, word: string) => new RegExp(`\\b${word}\\b`).test(out);

describe("a questão escolhida na Atenção aparece inteira", () => {
  const long: TuiData = { records: [], commits: [], questions: [ask("a", words(60)), ask("b", words(60, "q"))] };

  it.each([[80, 24], [120, 40], [200, 50], [260, 60]])("em %i por %i, e só ela", (width, height) => {
    const out = shown(long, view(), width, height);
    for (let i = 1; i <= 60; i++) expect(has(out, `p${i}`), `p${i}`).toBe(true);
    expect(has(out, "q60")).toBe(false);
    expect(has(shown(long, view(1), width, height), "q60")).toBe(true);
    for (const line of out.split("\n")) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    expect(out.split("\n")).toHaveLength(height);
  });

  it("os parágrafos da pergunta continuam separados", () => {
    const data: TuiData = { records: [], commits: [], questions: [ask("a", "Contexto curto.\n\n1. primeira\n2. segunda")] };
    const lines = shown(data, view(), 160, 40).split("\n").map((l) => l.trim());
    expect(lines).toEqual(expect.arrayContaining(["Contexto curto.", "1. primeira", "2. segunda"]));
  });

  it("maior que a tela, PgDn lê até o fim, PgUp volta e trocar de item recomeça do topo", () => {
    const data: TuiData = { records: [], commits: [], questions: [ask("a", words(900)), ask("b", "curta?")] };
    const press = (s: TuiState, key: string) => applyKey(s, key, [], { attentionKeys: ["E-1", "E-1"], attentionScroll: attentionScroll(data, s, NOW, 80, 24) }).state;
    let s = view();
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const out = shown(data, s, 80, 24);
      expect(out.split("\n")).toHaveLength(24);
      expect(out).toContain("PgUp/PgDn");
      // O começo repetido na linha do item não conta como leitura.
      for (const w of out.split("\n").filter((l) => l.startsWith("     ")).join(" ").match(/\bp\d+\b/g) ?? []) seen.add(w);
      s = press(s, "\u001b[6~");
    }
    expect(seen.size).toBe(900);
    expect(has(shown(data, press(s, "\u001b[5~"), 80, 24), "p900")).toBe(false);
    const back = press(press(s, "\u001b[B"), "\u001b[A");
    expect(has(shown(data, back, 80, 24), "p30")).toBe(true);
  });

  it("escrevendo a resposta, a pergunta continua inteira na tela", () => {
    const state: TuiState = { ...view(), mode: "input", replyTo: long.questions![0] };
    expect(has(shown(long, state, 100, 30), "p60")).toBe(true);
  });

  it("permissão e falha também abrem por inteiro", () => {
    const failed: RunRecord = { id: "f", agent: "dev", provider: "fake", mode: "dispatch", task: words(60, "t"), startedAt: ts, durationMs: 1, exitCode: 1, output: `começo\n${words(60, "e")}`, epic: "E-2" };
    const data: TuiData = { records: [failed], commits: [], permissions: [{ key: "r/1", runId: "r", agent: "dev", epic: "E-1", toolName: "Bash", description: words(60, "d"), since: ts }] };
    expect(has(shown(data, view(0), 200, 50), "d60")).toBe(true);
    const out = shown(data, view(1), 200, 50);
    expect(has(out, "t60") && has(out, "e60")).toBe(true);
  });

  it("com fila longa, o escolhido fica na tela em qualquer posição", () => {
    const data: TuiData = { records: [], commits: [], questions: Array.from({ length: 30 }, (_, i) => ({ ...ask(`id${i}`, `${words(40, `x${i}y`)}`), ts: new Date(NOW - (40 - i) * 60_000).toISOString() })) };
    for (let i = 0; i < 30; i++) {
      const out = shown(data, view(i), 100, 24);
      expect(has(out, `x${i}y40`), `item ${i}`).toBe(true);
      expect(out).toContain("❯ E-1");
      expect(out.split("\n")).toHaveLength(24);
    }
  });
});
