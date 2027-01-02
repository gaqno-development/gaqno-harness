import { afterEach, describe, expect, it } from "vitest";
import { selected as selectedStyle, setColorEnabled, truncateVisible, visibleWidth } from "../src/theme.js";
import { anchorSelection, applyKey, boardKeys, fitRows, frameLines, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";
import type { RunRecord } from "../src/types.js";
import { usageSeries } from "../src/usage.js";

const NOW = Date.parse("2026-12-30T15:00:00.000Z");

const record = (partial: Partial<RunRecord>): RunRecord => ({
  id: "x",
  agent: "dev",
  provider: "fake",
  mode: "dispatch",
  task: "t",
  startedAt: new Date(NOW - 60_000).toISOString(),
  durationMs: 1000,
  exitCode: 0,
  output: "",
  ...partial,
});

/** N épicos locais, do mais recente (EP-1) pro mais antigo. */
const manyEpics = (n: number, extra: Partial<TuiData> = {}): TuiData => ({
  records: Array.from({ length: n }, (_, i) => record({ id: `${i}`, epic: `EP-${i + 1}`, costUsd: 1, tokensUsed: 500, startedAt: new Date(NOW - (i + 1) * 60_000).toISOString() })),
  commits: ["abc123 um commit", "def456 outro commit"],
  ...extra,
});
const at = (data: TuiData, key: string, extra: Partial<TuiState> = {}): TuiState => ({ ...initialTuiState(), selectedKey: key, ...extra });

afterEach(() => setColorEnabled(false));

describe("altura do board", () => {
  const data = manyEpics(60);
  const sizes: [number, number][] = [[80, 24], [100, 16], [119, 30], [120, 24], [160, 45], [40, 12], [80, 8]];

  it.each(sizes)("%ix%i: cabe na tela, com cabeçalho, seleção e rodapé visíveis", (width, height) => {
    for (const key of ["EP-1", "EP-30", "EP-60"]) {
      const lines = renderTui(data, at(data, key), NOW, width, height).split("\n");
      expect(lines.length).toBeLessThanOrEqual(height);
      expect(lines.slice(0, 5).join("\n")).toContain("[Épicos]");
      expect(lines.some((l) => l.startsWith(`❯ ${key} `))).toBe(true);
      expect(lines[lines.length - 1]).toContain("q: sair");
      for (const line of lines) expect(visibleWidth(line)).toBeLessThan(width);
    }
  });

  it("diz quantos épicos há acima e abaixo, e a conta fecha com o que está na tela", () => {
    const out = renderTui(data, at(data, "EP-30"), NOW, 80, 24);
    const [, above, below] = /↑ (\d+) acima · ↓ (\d+) abaixo/.exec(out)!;
    const shown = out.split("\n").filter((l) => /^[❯ ] EP-\d+/.test(l)).length;
    expect(shown).toBeGreaterThan(5);
    expect(Number(above) + shown + Number(below)).toBe(60);
  });

  it("quando tudo cabe não há indicador de rolagem, e o rodapé fica na última linha da tela", () => {
    const lines = renderTui(manyEpics(3), initialTuiState(), NOW, 100, 40).split("\n");
    expect(lines).toHaveLength(40);
    expect(lines.join("\n")).not.toContain("acima");
    expect(lines.join("\n")).toContain("COMMITS RECENTES");
    expect(lines[39]).toContain("q: sair");
  });

  it("conversa longa não empurra o input nem a seleção pra fora", () => {
    const chat = Array.from({ length: 6 }, (_, i) => ({ role: "maestro" as const, text: `resposta ${i}` }));
    const out = renderTui(data, at(data, "EP-60", { chat, mode: "input", input: "oi" }), NOW, 80, 14);
    expect(out.split("\n").length).toBeLessThanOrEqual(14);
    expect(out).toContain("oi▌");
    expect(out).toContain("❯ EP-60");
  });

  it("sem height, nada é cortado", () => {
    const out = renderTui(data, initialTuiState(), NOW, 100);
    expect(out).toContain("EP-60");
  });
});

describe("fitRows (o corte de segurança de toda view)", () => {
  it("mantém o topo e a última linha", () => {
    expect(fitRows(["a", "b", "c", "rodapé"], 3)).toEqual(["a", "b", "rodapé"]);
    expect(fitRows(["a", "b"], 3)).toEqual(["a", "b"]);
    expect(fitRows(["a", "b", "rodapé"], 1)).toEqual(["rodapé"]);
  });
});

describe("a seleção segue a chave do épico", () => {
  it("o board reordena por atividade e o Enter continua abrindo o épico marcado", () => {
    let data = manyEpics(3);
    let state = anchorSelection(initialTuiState(), boardKeys(data, initialTuiState()));
    state = applyKey(state, "j", boardKeys(data, state)).state;
    expect(state.selectedKey).toBe("EP-2");
    // EP-3 ganha um run novo e sobe pro topo.
    data = { ...data, records: [...data.records, record({ epic: "EP-3", startedAt: new Date(NOW).toISOString() })] };
    const keys = boardKeys(data, state);
    expect(keys).toEqual(["EP-3", "EP-1", "EP-2"]);
    expect(renderTui(data, state, NOW)).toContain("❯ EP-2");
    expect(anchorSelection(state, keys).selected).toBe(2);
    expect(applyKey(state, "\r", keys).state.detailKey).toBe("EP-2");
    expect(applyKey(state, "k", keys).state.selectedKey).toBe("EP-1");
  });

  it("uma recarga vazia (record lido pela metade) não perde o épico marcado", () => {
    const state = anchorSelection({ ...initialTuiState(), selected: 1 }, ["A", "B"]);
    expect(state.selectedKey).toBe("B");
    const blip = anchorSelection(state, []);
    expect(anchorSelection(blip, ["B", "A"])).toMatchObject({ selected: 0, selectedKey: "B" });
  });

  it("se o épico some, vale a posição: o Enter abre o que está marcado na tela", () => {
    const state = { ...initialTuiState(), selected: 2, selectedKey: "C" };
    expect(applyKey(state, "\r", ["A", "B"]).state.detailKey).toBe("B");
  });
});

describe("largura visível de verdade", () => {
  it("emoji e caracteres largos ocupam 2 células; combinantes, 0", () => {
    expect(visibleWidth("🎼")).toBe(2);
    expect(visibleWidth("漢字")).toBe(4);
    expect(visibleWidth("한")).toBe(2);
    expect(visibleWidth("👍🏽")).toBe(2);
    expect(visibleWidth("👨‍👩‍👧")).toBe(2);
    expect(visibleWidth("🇧🇷")).toBe(2);
    expect(visibleWidth("⚠️")).toBe(2);
    expect(visibleWidth("e\u0301")).toBe(1);
    expect(visibleWidth("◆ █░ ▁▂ ● ❯ ▼ — ção")).toBe(19);
  });

  it("truncateVisible nunca parte um surrogate nem passa da largura", () => {
    expect(truncateVisible("a🎼b", 2)).toBe("a\x1b[0m");
    expect(truncateVisible("a🎼b", 3)).toBe("a🎼\x1b[0m");
    expect(truncateVisible("\x1b[1m🎼🎼\x1b[0m", 2)).toBe("\x1b[1m🎼\x1b[0m");
    expect(truncateVisible("e\u0301e\u0301e\u0301", 2)).toBe("e\u0301e\u0301\x1b[0m");
  });

  it("frameLines troca tab e controles, que moveriam o cursor fora da conta", () => {
    expect(frameLines("a\tb\rc", 80)).toBe("a  bc\x1b[K");
  });

  it("a linha selecionada reabre o fundo azul depois de cada reset interno", () => {
    setColorEnabled(true);
    const open = "\x1b[48;5;24;38;5;255m";
    expect(selectedStyle("a\x1b[1mb\x1b[0mc")).toBe(`${open}a\x1b[1mb\x1b[0m${open}c\x1b[0m`);
  });
});

describe("colunas por largura", () => {
  const data = manyEpics(3);
  const header = (width: number, state = initialTuiState()) => renderTui(data, state, NOW, width).split("\n").find((l) => l.includes("PROGRESSO"))!;

  it("em 80 colunas esconde coluna inteira em vez de cortar no meio", () => {
    const line = header(80);
    expect(line).toContain("AGENTES");
    expect(line).not.toContain("CUSTO");
    expect(visibleWidth(line)).toBeLessThan(80);
  });

  it("em 110 colunas mostra todas e o NOME fica com a sobra", () => {
    for (const label of ["ÉPICO", "NOME", "PROGRESSO", "AGENTES", "CUSTO", "ATIV"]) expect(header(110)).toContain(label);
    expect(header(118).indexOf("PROGRESSO")).toBe(header(110).indexOf("PROGRESSO") + 8);
  });


  it("em 160 o painel de providers quebra a linha entre valores e não toma a largura do NOME", () => {
    const out = renderTui({ ...data, budgets: { fake: { tokens: 60_000 } } }, initialTuiState(), NOW, 160);
    expect(out).toMatch(/limite 60,0k tok \S{10} /);
    const line = header(160);
    expect(line.indexOf("PROGRESSO") - line.indexOf("NOME")).toBeGreaterThanOrEqual(48);
    for (const l of out.split("\n")) expect(visibleWidth(l)).toBeLessThan(160);
  });

  it("a ordenação por uma coluna escondida continua dita no masthead", () => {
    const state = { ...initialTuiState(), sortKey: "cost" as const };
    expect(renderTui(data, state, NOW, 80).split("\n")[0]).toContain("CUSTO▼");
    expect(renderTui(data, state, NOW, 110).split("\n")[0]).not.toContain("CUSTO▼");
  });
});

describe("masthead com sparkbars de provider", () => {
  it("usageSeries distribui os tokens da janela em faixas, da mais antiga pra atual", () => {
    const series = usageSeries(
      [
        record({ tokensUsed: 100, startedAt: new Date(NOW - 1000).toISOString() }),
        record({ tokensUsed: 40, startedAt: new Date(NOW - 5 * 3_600_000 + 1000).toISOString() }),
        record({ tokensUsed: 999, startedAt: new Date(NOW - 6 * 3_600_000).toISOString() }),
      ],
      NOW,
      5,
    );
    expect(series.get("fake")).toEqual([40, 0, 0, 0, 100]);
  });

  it("provider que não reporta token vira contagem de runs, dita como runs", () => {
    const data: TuiData = { records: [record({ epic: "A" }), record({ epic: "A" })], commits: [] };
    const line = renderTui(data, initialTuiState(), NOW, 100, 24).split("\n")[1];
    expect(line).toMatch(/fake ▁+█ 2 runs/);
  });

  it("a segunda linha traz a tendência; percentual só com limite configurado", () => {
    const records = [record({ epic: "A", tokensUsed: 500 })];
    const plain = renderTui({ records, commits: [] }, initialTuiState(), NOW, 100, 24).split("\n")[1];
    expect(plain).toMatch(/fake ▁+█ 500 tok/);
    expect(plain).not.toContain("%");
    const capped = renderTui({ records, commits: [], budgets: { fake: { tokens: 1000 } } }, initialTuiState(), NOW, 100, 24).split("\n")[1];
    expect(capped).toContain("50% do limite");
  });

  it("provider que não cabe vira contagem, nunca texto pela metade", () => {
    const records = Array.from({ length: 8 }, (_, i) => record({ provider: `provider-${i}`, epic: "A", tokensUsed: 10 }));
    const line = renderTui({ records, commits: [] }, initialTuiState(), NOW, 80, 24).split("\n")[1];
    expect(visibleWidth(line)).toBeLessThan(80);
    expect(line).toMatch(/\+\d+$/);
    expect(renderTui({ records, commits: [] }, initialTuiState(), NOW, 18, 24).split("\n")[1]).toContain("8 providers");
  });
});

describe("fila de atenção no board", () => {
  const waiting = manyEpics(3, {
    records: [
      ...manyEpics(3).records,
      record({ id: "falhou", agent: "revisor", epic: "EP-2", exitCode: 1, output: "quebrou o build", startedAt: new Date(NOW - 30 * 60_000).toISOString() }),
      record({ id: "empacado", epic: "EP-3", status: "running", task: "migrar o banco", startedAt: new Date(NOW - 40 * 60_000).toISOString(), updatedAt: new Date(NOW - 35 * 60_000).toISOString() }),
    ],
    questions: [{ id: "q1", key: "EP-1", text: "Posso apagar a branch velha?", ts: new Date(NOW - 5 * 60_000).toISOString() }],
  } as Partial<TuiData>);

  it.each([[100, 40], [160, 45]])("%ix%i: mostra a contagem e um item por linha, na ordem de attentionItems", (width, height) => {
    const lines = renderTui(waiting, initialTuiState(), NOW, width, height).split("\n");
    const head = lines.findIndex((l) => l.includes("PEDE A SUA ATENÇÃO"));
    expect(head).toBeGreaterThanOrEqual(0);
    expect(lines[head]).toContain("PEDE A SUA ATENÇÃO (3) · g abre");
    // Uma linha por item, logo abaixo do título (no painel da direita quando há duas colunas), na ordem de attentionItems.
    const rowOf = (re: RegExp) => lines.findIndex((l) => re.test(l));
    const question = rowOf(/EP-1\s+Posso apagar a branch/);
    const stuck = rowOf(/EP-3\s+migrar o banco/);
    const failure = rowOf(/EP-2\s+t\s*$/);
    expect([question, stuck, failure]).toEqual([head + 1, head + 2, head + 3]);
    expect(lines.length).toBeLessThanOrEqual(height);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThan(width);
  });

  it("sem itens de atenção o bloco não aparece", () => {
    expect(renderTui(manyEpics(3), initialTuiState(), NOW, 100, 40)).not.toContain("PEDE A SUA ATENÇÃO");
  });

  it("tela baixa: a fila cede lugar para a tabela, que continua com a seleção à vista", () => {
    const lines = renderTui(waiting, at(waiting, "EP-3"), NOW, 80, 12).split("\n");
    expect(lines.length).toBeLessThanOrEqual(12);
    expect(lines.some((l) => l.startsWith("❯ EP-3 "))).toBe(true);
    expect(lines.join("\n")).not.toContain("PEDE A SUA ATENÇÃO");
    expect(lines[0]).toContain("Atenção 3");
  });
});
