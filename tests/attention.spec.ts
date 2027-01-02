import { describe, expect, it } from "vitest";
import type { HarnessRun } from "../src/contract.js";
import { applyKey, attentionItems, boardV2Runs, cancelTargets, heartbeat, heartbeatLabel, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";
import type { RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const record = (partial: Partial<RunRecord>): RunRecord => ({
  id: "x",
  agent: "dev",
  provider: "fake",
  mode: "dispatch",
  task: "tarefa",
  startedAt: ago(1),
  durationMs: 1000,
  exitCode: 0,
  output: "",
  ...partial,
});
const v2 = (partial: Partial<HarnessRun>): HarnessRun => ({
  runId: "v",
  itemKey: "PROJX-1",
  title: "título",
  state: "done",
  attempt: 1,
  maxAttempts: 3,
  budgetTokens: 0,
  usedTokens: 0,
  usedCostUsd: 0,
  steps: [],
  createdAt: ago(60),
  updatedAt: ago(1),
  ...partial,
});
const data: TuiData = {
  commits: [],
  records: [
    record({ id: "falhou", epic: "E-3", exitCode: 1, startedAt: ago(120) }),
    record({ id: "falha-velha", epic: "E-9", exitCode: 1, startedAt: ago(60 * 25) }),
    record({ id: "cancelado", epic: "E-9", status: "cancelled", exitCode: 1 }),
    record({ id: "ok", epic: "E-9" }),
    record({ id: "quieto", epic: "E-9", status: "running", startedAt: ago(10), updatedAt: ago(5) }),
    record({ id: "empacado", epic: "E-2", status: "running", startedAt: ago(40), updatedAt: ago(35) }),
    record({ id: "orfao", epic: "E-4", status: "running", orphan: true }),
  ],
  v2runs: [v2({ runId: "v-falhou", itemKey: "E-5", state: "failed", updatedAt: ago(3) }), v2({ runId: "v-espera", itemKey: "E-1", state: "waiting_approval", updatedAt: ago(600) })],
};

describe("attentionItems", () => {
  it("aprovação primeiro, depois empacados e órfãos, depois falhas das últimas 24h", () => {
    expect(attentionItems(data, NOW).map((i) => [i.kind, i.id])).toEqual([
      ["approval", "v-espera"],
      ["stuck", "empacado"],
      ["stuck", "orfao"],
      ["failure", "v-falhou"],
      ["failure", "falhou"],
    ]);
    expect(attentionItems({ records: [], commits: [] }, NOW)).toEqual([]);
  });

  it("boardV2Runs não corta quem espera aprovação depois do décimo run", () => {
    const runs = [...Array.from({ length: 12 }, (_, i) => v2({ runId: `r${i}` })), v2({ runId: "espera", state: "waiting_approval" })];
    const kept = boardV2Runs(runs, NOW).map((r) => r.runId);
    expect(kept).toHaveLength(11);
    expect(kept).toContain("espera");
  });
});

describe("a fila de atenção (tecla g)", () => {
  const keys = ["B-1"];
  const ctx = { attentionKeys: attentionItems(data, NOW).map((i) => i.epicKey) };
  const origins: TuiState[] = [
    initialTuiState(),
    { ...initialTuiState(), view: "detail", detailKey: "B-1" },
    { ...initialTuiState(), view: "thinking", detailKey: "B-1" },
    { ...initialTuiState(), view: "console", output: { title: "> roster", lines: [] } },
  ];
  it.each(origins.map((s) => [s.view, s] as const))("abre de %s e Esc volta pra lá", (_view, origin) => {
    const opened = applyKey(origin, "g", keys, ctx).state;
    expect(opened.view).toBe("attention");
    const back = applyKey(opened, "\u001b", keys, ctx);
    expect([back.state.view, back.state.detailKey, back.state.output]).toEqual([origin.view, origin.detailKey, origin.output]);
    expect(back.refresh).toBe(true);
  });

  it("↑/↓ navegam nas pontas e Enter abre o épico do item", () => {
    let s = applyKey(initialTuiState(), "g", keys, ctx).state;
    s = applyKey(s, "\u001b[A", keys, ctx).state;
    s = applyKey(s, "\u001b[B", keys, ctx).state;
    expect(s.selected).toBe(0);
    const opened = applyKey(s, "\r", keys, ctx);
    expect(opened.state).toMatchObject({ view: "detail", detailKey: "E-2" });
    expect(opened.refresh).toBe(true);
    for (let i = 0; i < 20; i++) s = applyKey(s, "j", keys, ctx).state;
    expect(applyKey(s, "\r", keys, ctx).state.detailKey).toBe("E-3");
  });

  it("digitar g numa mensagem não abre a fila", () => {
    const typed = applyKey({ ...initialTuiState(), mode: "input" }, "g", keys, ctx).state;
    expect(typed).toMatchObject({ view: "board", input: "g" });
  });

  it("a tela mostra os três grupos, e a vazia diz que nada espera", () => {
    const view = { ...initialTuiState(), view: "attention" as const };
    const out = renderTui(data, view, NOW);
    for (const text of ["APROVAÇÃO", "EMPACADOS", "FALHAS", "E-1", "E-2", "órfão"]) expect(out).toContain(text);
    expect(renderTui({ records: [], commits: [] }, view, NOW)).toContain("Nada precisa de você");
  });
});

describe("x no detalhe pede confirmação", () => {
  const running = [
    record({ id: "velho", agent: "rafa", epic: "E-1", status: "running", startedAt: ago(9) }),
    record({ id: "novo", agent: "clara", epic: "E-1", status: "running", startedAt: ago(2) }),
    record({ id: "outro", epic: "E-2", status: "running" }),
  ];
  const detail = { ...initialTuiState(), view: "detail" as const, detailKey: "E-1" };
  const ctx = { cancelTargets: cancelTargets(running, "E-1", NOW) };

  it("a primeira tecla só pergunta, nomeando o run e quantos há; s confirma aquele id", () => {
    const asked = applyKey(detail, "x", [], ctx);
    expect(asked.cancel).toBeUndefined();
    const out = renderTui({ records: running, commits: [] }, asked.state, NOW);
    expect(out).toContain("clara via fake");
    expect(out).toContain("1 de 2");
    const confirmed = applyKey(asked.state, "s", [], ctx);
    expect(confirmed.cancel).toBe("novo");
    expect(confirmed.state.confirm).toBeUndefined();
  });

  it("x de novo passa pro próximo run; qualquer outra tecla desiste sem agir", () => {
    const second = applyKey(applyKey(detail, "x", [], ctx).state, "x", [], ctx).state;
    expect(applyKey(second, "s", [], ctx).cancel).toBe("velho");
    const gaveUp = applyKey(second, "q", [], ctx);
    expect(gaveUp.cancel).toBeUndefined();
    expect(gaveUp.state).toMatchObject({ view: "detail", quit: false });
    expect(gaveUp.state.confirm).toBeUndefined();
  });

  it("sem run rodando, avisa em vez de perguntar", () => {
    const none = applyKey(detail, "x", [], { cancelTargets: [] });
    expect(none.cancel).toBeUndefined();
    expect(renderTui({ records: [], commits: [] }, none.state, NOW)).toContain("Nenhum run rodando em E-1");
  });

  it("q com agente trabalhando nesta TUI pergunta antes; sem agente sai direto", () => {
    const asked = applyKey(initialTuiState(), "q", [], { liveRuns: 2 }).state;
    expect(asked.quit).toBe(false);
    expect(renderTui({ records: [], commits: [] }, asked, NOW)).toContain("2 agente(s)");
    expect(applyKey(asked, "s", [], { liveRuns: 2 }).state.quit).toBe(true);
    expect(applyKey(asked, "\u001b", [], { liveRuns: 2 }).state.quit).toBe(false);
    expect(applyKey(initialTuiState(), "q", [], {}).state.quit).toBe(true);
  });
});

describe("heartbeat por nível", () => {
  const run = (startedMin: number, signalMin: number, extra: Partial<RunRecord> = {}) => record({ status: "running", startedAt: ago(startedMin), updatedAt: ago(signalMin), ...extra });
  it("sinal recente, silêncio aos 2 min, empacado só depois do tempo da etapa, órfão", () => {
    expect(heartbeat(run(20, 1), NOW)).toMatchObject({ level: "ok", stale: false });
    expect(heartbeat(run(20, 5), NOW)).toMatchObject({ level: "quiet", stale: true });
    expect(heartbeat(run(29, 28), NOW).level).toBe("quiet");
    expect(heartbeat(run(31, 5), NOW).level).toBe("stuck");
    expect(heartbeat(run(31, 0), NOW).level).toBe("ok");
    expect(heartbeat(run(1, 0, { orphan: true }), NOW).level).toBe("orphan");
    expect(heartbeat(record({}), NOW)).toMatchObject({ level: "ok", stale: false });
  });
  it("o texto do silêncio não acusa ninguém de empacado", () => {
    expect(heartbeatLabel(run(20, 1), NOW)).toContain("sinal há 1m00s");
    expect(heartbeatLabel(run(20, 5), NOW)).toContain("em silêncio há 5m00s");
    expect(heartbeatLabel(run(20, 5), NOW)).not.toContain("empacado");
    expect(heartbeatLabel(run(40, 35), NOW)).toContain("empacado");
    expect(heartbeatLabel(run(1, 0, { orphan: true }), NOW)).toContain("órfão");
  });
});
