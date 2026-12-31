import { describe, expect, it } from "vitest";
import type { RunRecord } from "../src/types.js";
import { visibleWidth } from "../src/theme.js";
import { chatTail, dockLines } from "../src/tui/dock.js";
import { applyKey, initialTuiState, measurePanel, normalizeKey, renderTui, type TuiData, type TuiState } from "../src/tui.js";
import type { RunRecord } from "../src/types.js";

const UP = "\u001b[A";
const PGUP = "\u001b[5~";
const PGDN = "\u001b[6~";
const END = "\u001b[F";
const empty: TuiData = { records: [], commits: [] };
const run = (partial: Partial<RunRecord>): RunRecord => ({
  id: "r1", agent: "dev", provider: "fake", mode: "dispatch", epic: "E-1", task: "t", startedAt: new Date().toISOString(), durationMs: 0, exitCode: 0, output: "", status: "running", ...partial,
});
const numbered = (n: number, prefix = "linha") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}.`).join("\n");
/** Um passo do loop: tecla, medida e quadro. */
const step = (state: TuiState, data: TuiData, key?: string, width = 80, height = 24) => {
  const next = measurePanel(data, key ? applyKey(state, key, []).state : state, Date.now(), width, height);
  return { state: next, out: renderTui(data, next, Date.now(), width, height) };
};

describe("console rolável", () => {
  const consoleState = (text: string): TuiState => ({ ...initialTuiState(), view: "console", output: { title: "> roster", lines: text.split("\n") } });

  it("cabe na altura, mostra a posição e chega à última linha", () => {
    let s = step(consoleState(numbered(100)), empty);
    expect(s.out.split("\n").length).toBeLessThanOrEqual(24);
    expect(s.out).toContain("linha 1.");
    expect(s.out).toMatch(/linhas 1-\d+ de 100/);
    s = step(s.state, empty, PGDN);
    expect(s.out).not.toContain("linha 1.");
    s = step(s.state, empty, END);
    expect(s.out).toContain("linha 100.");
  });

  it("linha longa quebra em vez de ser cortada", () => {
    const s = step(consoleState(`${"x".repeat(200)}FIM`), empty);
    expect(s.out).toContain("FIM");
    for (const l of s.out.split("\n")) expect([...l].length).toBeLessThanOrEqual(80);
  });

  it("sair e voltar ao console começa do topo", () => {
    const s = step(step(consoleState(numbered(100)), empty).state, empty, END);
    const closed = applyKey(s.state, "\u001b", []).state;
    expect(step({ ...closed, view: "console", output: { title: "b", lines: numbered(100).split("\n") } }, empty).out).toContain("linha 1.");
  });
});

describe("thinking que segue o fim", () => {
  const thinking = (): TuiState => ({ ...initialTuiState(), view: "thinking", detailKey: "E-1" });
  const live = (n: number, id = "r1"): TuiData => ({ records: [run({ id, thinking: numbered(n) })], commits: [] });

  it("mostra o texto mais novo; subir congela a leitura e End volta ao vivo", () => {
    let s = step(thinking(), live(100));
    expect(s.out).toContain("linha 100.");
    s = step(s.state, live(120));
    expect(s.out).toContain("linha 120.");
    s = step(s.state, live(120), UP);
    expect(s.out).not.toContain("linha 120.");
    expect(s.out).toContain("pausado");
    const before = s.out.match(/linha \d+\./g);
    expect(step(s.state, live(900)).out.match(/linha \d+\./g)).toEqual(before);
    s = step(s.state, live(900), END);
    expect(s.out).toContain("linha 900.");
  });

  it("run novo não troca o texto de quem está lendo o anterior", () => {
    let s = step(thinking(), live(100));
    s = step(s.state, live(100), PGUP);
    const both: TuiData = { records: [run({ status: "done", thinking: numbered(100) }), run({ id: "r2", thinking: "outro" })], commits: [] };
    s = step(s.state, both);
    expect(s.out).toMatch(/linha \d+\./);
    expect(s.out).not.toContain("outro");
  });

  it("a janela tem as 500 linhas mais novas", () => {
    let s = step(thinking(), live(700));
    s = step(s.state, live(700), "\u001b[H");
    expect(s.out).toContain("linha 201.");
    expect(s.out).toMatch(/de 500/);
  });

  it("run sem thinking deixa ler a saída inteira", () => {
    const data: TuiData = { records: [run({ status: "done", output: numbered(100) })], commits: [] };
    let s = step(thinking(), data);
    expect(s.out).toContain("não expôs thinking");
    s = step(s.state, data, "\u001b[H");
    expect(s.out).toContain("linha 1.");
  });
});

describe("input nos modos i e :", () => {
  it("colagem com várias linhas não envia; o Enter seguinte envia tudo", () => {
    let s = applyKey(initialTuiState(), "i", []).state;
    for (const key of ["\u001b[200~", "a", "\r", "b", "\u001b[201~"]) {
      const r = applyKey(s, key, []);
      expect(r.submit).toBeUndefined();
      s = r.state;
    }
    expect(applyKey(s, "\r", []).submit).toBe("a\nb");
  });

  it("colagem fora do input é descartada: nenhuma letra vira atalho", () => {
    let s = initialTuiState();
    for (const key of ["\u001b[200~", "q", "p", "\r", "\u001b[201~"]) s = applyKey(s, key, ["E-1"]).state;
    expect(s).toEqual({ ...initialTuiState(), selectedKey: "E-1" }); // a seleção se prende ao épico
  });

  it("o histórico do Maestro e o do comando são separados", () => {
    const send = (s: TuiState, open: string, text: string) => {
      let n = applyKey(s, open, []).state;
      for (const ch of text) n = applyKey(n, ch, []).state;
      return { ...applyKey(n, "\r", []).state, mode: "nav" as const };
    };
    const s = send(send(initialTuiState(), "i", "oi"), ":", "roster");
    expect(applyKey(applyKey(s, "i", []).state, UP, []).state.input).toBe("oi");
    expect(applyKey(applyKey(s, ":", []).state, UP, []).state.input).toBe("roster");
  });

  it("normalizeKey traduz Home, End, PgUp, PgDn e Delete", () => {
    expect(normalizeKey("\u001b[1~", { name: "home" })).toBe("\u001b[H");
    expect(normalizeKey("\u001bOF", { name: "end" })).toBe("\u001b[F");
    expect(normalizeKey("\u001b[5~", { name: "pageup" })).toBe(PGUP);
    expect(normalizeKey("\u001b[6~", { name: "pagedown" })).toBe(PGDN);
    expect(normalizeKey("\u001b[3~", { name: "delete" })).toBe("\u001b[3~");
  });
});

describe("resumo da conversa e fronteira : × i", () => {
  const plainState = (patch: Partial<TuiState>): TuiState => ({ ...initialTuiState(), ...patch });

  it("a resposta sai com o markdown desenhado, no limite de linhas, e diz quanto falta", () => {
    const text = `Despacho **3 frentes**:\n\n${Array.from({ length: 20 }, (_, i) => `${i + 1}. **E-${i}**: item`).join("\n")}`;
    const lines = chatTail(plainState({ chat: [{ role: "user", text: "continue" }, { role: "maestro", text }] }), 60, 8);
    expect(lines).toHaveLength(8);
    expect(lines[0]).toBe("❯ continue");
    expect(lines[1]).toBe("⏺ Despacho 3 frentes:");
    expect(lines.join("\n")).not.toContain("**");
    expect(lines.at(-1)).toMatch(/\+\d+ linhas · leia na aba Conversa/);
    for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(60);
  });

  it("o input diz com quem você está falando", () => {
    expect(dockLines(plainState({ mode: "command" }), "", 80, ["q: sair"]).at(-1)).toMatch(/comando exato/);
    expect(dockLines(plainState({ mode: "input" }), "", 80, ["q: sair"]).at(-1)).toMatch(/conversa com a IA/);
  });

  it("faltando altura saem a conversa e as réguas, nunca o texto digitado nem os atalhos", () => {
    const chat = [{ role: "maestro" as const, text: "resposta" }];
    for (const room of [2, 3, 4, 6, 20]) {
      const lines = dockLines(plainState({ chat, mode: "input", input: "oi" }), "", 80, ["a", "q: sair"], room);
      expect(lines.length).toBeLessThanOrEqual(room);
      expect(lines.join("\n")).toContain("oi▌");
    }
    expect(dockLines(plainState({ chat }), "", 80, ["a", "q: sair"], 1)).toEqual(["q: sair"]);
  });

  it("agente trabalhando aparece no pé de qualquer tela, com o que ele está fazendo", () => {
    const now = Date.parse("2026-12-30T12:00:00.000Z");
    const run = { id: "a", agent: "dev", provider: "fake", mode: "dispatch", task: "t", epic: "E-1", startedAt: "2026-12-30T11:59:00.000Z", durationMs: 0, exitCode: 0, output: "", status: "running", activity: "Bash: npm test" } as RunRecord;
    const data: TuiData = { records: [run], commits: [] };
    for (const view of [{}, { view: "detail" as const, detailKey: "E-2" }, { view: "attention" as const }]) {
      expect(renderTui(data, plainState(view), now, 100, 30)).toContain("dev no E-1 há 1m00s · Bash: npm test");
    }
  });

  it("sem altura, o painel mostra tudo", () => {
    const state: TuiState = { ...initialTuiState(), view: "console", output: { title: "x", lines: numbered(100).split("\n") } };
    expect(renderTui(empty, measurePanel(empty, state, Date.now(), 80), Date.now(), 80)).toContain("linha 100.");
  });

  it("o rodapé do board distingue os dois", () => {
    const out = renderTui(empty, initialTuiState(), Date.now(), 80);
    expect(out).toContain(": comando exato");
    expect(out).toContain("i: conversa com o Maestro");
  });

  it("? abre o painel de ajuda legível em 80x24, rolável, e Esc fecha", () => {
    let s = step(initialTuiState(), empty, "?");
    expect(s.out).toContain("AJUDA");
    expect(s.out.split("\n").length).toBeLessThanOrEqual(24);
    for (const l of s.out.split("\n")) expect([...l].length).toBeLessThanOrEqual(80);
    const first = s.out;
    s = step(s.state, empty, END);
    expect(first + s.out).toMatch(/determinístico/);
    expect(first + s.out).toMatch(/conversacional/);
    expect(applyKey(s.state, "\u001b", []).state.help).toBe(false);
    expect(applyKey(s.state, "q", []).state.quit).toBe(false);
  });
});
