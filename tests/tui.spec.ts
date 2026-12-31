import { describe, expect, it } from "vitest";
import type { HarnessRun } from "../src/contract.js";
import type { EpicProgress } from "../src/epics.js";
import type { TrackerIssue } from "../src/tracker.js";
import { allEpicKeys, applyKey, frameLines, initialTuiState, normalizeKey, progressBar, renderEpicDetail, renderTui, type TuiData } from "../src/tui.js";
import type { RunRecord } from "../src/types.js";

const keys = ["MTPLK-1", "MTPLK-2", "MTPLK-3"];

const record = (partial: Partial<RunRecord>): RunRecord => ({
  id: "x",
  agent: "dev",
  provider: "fake",
  mode: "dispatch",
  task: "tarefa longa",
  startedAt: "2026-12-30T00:00:00.000Z",
  durationMs: 2000,
  exitCode: 0,
  output: "",
  ...partial,
});

const epicProgress = (partial: Partial<EpicProgress["epic"]> & Partial<EpicProgress>): EpicProgress => ({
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
  childrenDone: partial.childrenDone ?? 2,
  eta: partial.eta ?? "2027-01-20T10:00:00.000Z",
});

describe("applyKey — navegação e detalhe", () => {
  it("j/k navegam sem passar das pontas", () => {
    let s = initialTuiState();
    s = applyKey(s, "j", keys).state;
    s = applyKey(s, "j", keys).state;
    s = applyKey(s, "j", keys).state;
    expect(s.selected).toBe(2);
    s = applyKey(s, "k", keys).state;
    expect(s.selected).toBe(1);
  });

  it("Enter e → abrem o detalhe do épico selecionado; ← e Esc voltam", () => {
    let s = applyKey(initialTuiState(), "\r", keys).state;
    expect(s.view).toBe("detail");
    expect(s.detailKey).toBe("MTPLK-1");
    s = applyKey(s, "\u001b[D", keys).state;
    expect(s.view).toBe("board");
    s = applyKey(s, "\u001b[C", keys).state;
    expect(s.view).toBe("detail");
    s = applyKey(s, "\u001b", keys).state;
    expect(s.view).toBe("board");
  });

  it("p pausa, ? ajuda, r pede refresh, q e Ctrl+C saem", () => {
    const s = initialTuiState();
    expect(applyKey(s, "p", keys).state.paused).toBe(true);
    expect(applyKey(s, "?", keys).state.help).toBe(true);
    expect(applyKey(s, "r", keys).refresh).toBe(true);
    expect(applyKey(s, "q", keys).state.quit).toBe(true);
    expect(applyKey(s, "\u0003", keys).state.quit).toBe(true);
  });
});

describe("teclas direcionais — todas as formas que um terminal manda", () => {
  it("SS3 (modo aplicação, comum no Windows Terminal): ↑↓ navegam, → abre, ← volta", () => {
    let s = applyKey(initialTuiState(), "\u001bOB", keys).state; // ↓ SS3
    expect(s.selected).toBe(1);
    s = applyKey(s, "\u001bOA", keys).state; // ↑ SS3
    expect(s.selected).toBe(0);
    s = applyKey(s, "\u001bOC", keys).state; // → SS3
    expect(s.view).toBe("detail");
    s = applyKey(s, "\u001bOD", keys).state; // ← SS3
    expect(s.view).toBe("board");
  });

  it("normalizeKey traduz o objeto do readline (name) pras sequências canônicas", () => {
    expect(normalizeKey("", { name: "up" })).toBe("\u001b[A");
    expect(normalizeKey("", { name: "down" })).toBe("\u001b[B");
    expect(normalizeKey("", { name: "right" })).toBe("\u001b[C");
    expect(normalizeKey("", { name: "left" })).toBe("\u001b[D");
    expect(normalizeKey("", { name: "return" })).toBe("\r");
    expect(normalizeKey("", { name: "escape" })).toBe("\u001b");
    expect(normalizeKey("", { name: "backspace" })).toBe("\u007f");
    expect(normalizeKey("", { name: "c", ctrl: true })).toBe("\u0003");
    expect(normalizeKey("x", { name: "x" })).toBe("x");
    expect(normalizeKey("\u001bOB", { name: "down" })).toBe("\u001b[B");
  });
});

describe("applyKey — a conversa com o Maestro (tecla i)", () => {
  it("i abre o input; digitar monta a mensagem; Enter envia e entra em thinking", () => {
    let s = applyKey(initialTuiState(), "i", keys).state;
    expect(s.mode).toBe("input");
    for (const ch of "oi maestro") s = applyKey(s, ch, keys).state;
    expect(s.input).toBe("oi maestro");
    s = applyKey(s, "\u007f", keys).state;
    expect(s.input).toBe("oi maestr");
    const sent = applyKey(s, "\r", keys);
    expect(sent.submit).toBe("oi maestr");
    expect(sent.state.mode).toBe("thinking");
    expect(sent.state.chat).toEqual([{ role: "user", text: "oi maestr" }]);
  });

  it("Esc cancela o input sem enviar; em thinking, o primeiro q avisa e o segundo sai", () => {
    let s = applyKey(initialTuiState(), ":", keys).state;
    s = applyKey(s, "x", keys).state;
    const cancelled = applyKey(s, "\u001b", keys);
    expect(cancelled.state.mode).toBe("nav");
    expect(cancelled.submit).toBeUndefined();
    const thinking = { ...initialTuiState(), mode: "thinking" as const };
    const warned = applyKey(thinking, "q", keys).state;
    expect(warned.quit).toBe(false);
    expect(warned.notice).toContain("q de novo");
    expect(applyKey(warned, "q", keys).state.quit).toBe(true);
    expect(applyKey(thinking, "\u0003", keys).state.quit).toBe(true);
  });
});

describe("o Maestro pensando não prende a tela", () => {
  const waiting = (view: TuiState["view"]): TuiState => ({ ...initialTuiState(), view, detailKey: "A", mode: "thinking", maestroPending: 1 });
  it("um Esc só volta do épico para a lista, e as setas e o Enter já valem", () => {
    expect(applyKey(waiting("detail"), "\u001b", keys).state).toMatchObject({ view: "board", mode: "nav" });
    expect(applyKey(waiting("board"), "j", keys).state.selected).toBe(1);
    expect(applyKey(waiting("board"), "\r", keys).state.view).toBe("detail");
    expect(applyKey(waiting("detail"), "\u001b[Z", keys).state.view).toBe("session");
  });
  it("o aviso continua na tela depois de navegar, até a resposta chegar", () => {
    const state = applyKey(waiting("detail"), "\u001b", keys).state;
    const data: TuiData = { records: [], commits: [] };
    expect(renderTui(data, state, Date.now(), 100, 30)).toContain("Maestro pensando");
    expect(renderTui(data, { ...state, maestroPending: 0 }, Date.now(), 100, 30)).not.toContain("Maestro pensando");
  });
  it("/comando digitado na conversa do board roda como comando, em vez de ir para o Maestro", () => {
    let s = applyKey(initialTuiState(), "i", keys).state;
    for (const ch of "/roster") s = applyKey(s, ch, keys).state;
    const sent = applyKey(s, "\r", keys);
    expect(sent.command).toBe("roster");
    expect(sent.submit).toBeUndefined();
  });
});

describe("cobrar e menu", () => {
  it("c cobra o épico marcado na lista ou aberto, e não empilha cobrança", () => {
    const board = applyKey({ ...initialTuiState(), selected: 1 }, "c", ["A", "B"]);
    expect(board.submit).toContain("Cobrança do B");
    expect(board.state.mode).toBe("thinking");
    expect(applyKey({ ...initialTuiState(), view: "detail", detailKey: "A" }, "c", ["A", "B"]).submit).toContain("Cobrança do A");
    const busy = applyKey({ ...initialTuiState(), maestroPending: 1 }, "c", ["A"]);
    expect(busy.submit).toBeUndefined();
    expect(busy.state.queue).toHaveLength(1);
    expect(applyKey(busy.state, "c", ["A"]).state.queue).toHaveLength(1); // a mesma cobrança não entra duas vezes
    expect(applyKey(busy.state, "d", ["A"]).state.queue).toHaveLength(0);
    expect(applyKey(initialTuiState(), "c", []).submit).toBeUndefined();
  });
  it("/ abre o menu de comandos na conversa, sem apagar um rascunho", () => {
    expect(applyKey(initialTuiState(), "/", ["A"]).state).toMatchObject({ view: "session", input: "/" });
    const base = initialTuiState();
    expect(applyKey({ ...base, session: { ...base.session, draft: "oi" } }, "/", ["A"]).state.input).toBe("oi");
  });
});

describe("applyKey — a linha de comando da TUI (tecla :)", () => {
  it(": abre o comando; Enter devolve o comando pra executar; Esc cancela", () => {
    let s = applyKey(initialTuiState(), ":", keys).state;
    expect(s.mode).toBe("command");
    for (const ch of "roster") s = applyKey(s, ch, keys).state;
    const sent = applyKey(s, "\r", keys);
    expect(sent.command).toBe("roster");
    expect(sent.submit).toBeUndefined();
    let c = applyKey(initialTuiState(), ":", keys).state;
    c = applyKey(c, "x", keys).state;
    const cancelled = applyKey(c, "\u001b", keys);
    expect(cancelled.state.mode).toBe("nav");
    expect(cancelled.command).toBeUndefined();
  });

  it("a vista console volta pro board com Esc", () => {
    const s = { ...initialTuiState(), view: "console" as const, output: { title: "> roster", lines: ["a", "b"] } };
    expect(applyKey(s, "\u001b", keys).state.view).toBe("board");
  });
});

describe("allEpicKeys", () => {
  it("épicos do tracker primeiro; grupos locais novos entram no fim", () => {
    const records = [record({ epic: "MTPLK-1" }), record({ epic: "LOCAL-9" })];
    expect(allEpicKeys(records, [epicProgress({})])).toEqual(["MTPLK-1", "LOCAL-9"]);
  });
});

describe("progressBar", () => {
  it("proporcional, com teto e piso", () => {
    expect(progressBar(0, 4, 8)).toBe("░░░░░░░░");
    expect(progressBar(4, 4, 8)).toBe("████████");
    expect(progressBar(1, 2, 8)).toBe("████░░░░");
    expect(progressBar(0, 0, 8)).toBe("░░░░░░░░");
  });
});

describe("renderTui (board)", () => {
  it("épico do tracker vira linha de COLUNAS com o nome do épico; Maestro aparece no topo", () => {
    const data: TuiData = { records: [], commits: [], epics: [epicProgress({})] };
    const out = renderTui(data, initialTuiState(), Date.now());
    expect(out).toContain("MTPLK-1");
    expect(out).toContain("Nova tela de Campanhas");
    expect(out).toContain("2/10");
    expect(out).toContain("ÉPICO");
    expect(out).toContain("AGENTES");
    expect(out).toContain("Maestro");
  });

  it("s cicla a coluna de ordenação e S inverte o sentido", () => {
    let s = initialTuiState();
    expect(s.sortKey).toBe("activity");
    s = applyKey(s, "s", keys).state;
    expect(s.sortKey).toBe("progress");
    s = applyKey(s, "s", keys).state;
    expect(s.sortKey).toBe("cost");
    expect(applyKey(s, "S", keys).state.sortDir).toBe(1);
  });

  it("o painel de providers mostra o consumo da janela de 5h", () => {
    const data: TuiData = {
      records: [
        record({ epic: "MTPLK-1", provider: "claude-code", costUsd: 1.25, tokensUsed: 4000, startedAt: new Date().toISOString() }),
      ],
      commits: [],
      epics: [epicProgress({})],
    };
    const out = renderTui(data, initialTuiState(), Date.now());
    expect(out).toContain("JANELA DE 5H");
    expect(out).toContain("claude-code");
    expect(out).toContain("$1.25");
  });

  it("a conversa e o input aparecem no board", () => {
    const state = {
      ...initialTuiState(),
      mode: "input" as const,
      input: "como está o MTPLK-1?",
      chat: [{ role: "maestro" as const, text: "Andamento normal." }],
    };
    const out = renderTui({ records: [], commits: [] }, state, Date.now());
    expect(out).toContain("Andamento normal.");
    expect(out).toContain("como está o MTPLK-1?");
  });
});

describe("frameLines (o redraw da TUI)", () => {
  it("toda linha termina com ESC[K — sem isso, o resto da linha anterior vaza na tela (print do Gabriel)", () => {
    const out = frameLines("linha longa anterior\ncurta", 120);
    for (const line of out.split("\n")) expect(line.endsWith("\u001b[K")).toBe(true);
  });
  it("trunca pela largura visível, fecha o estilo e apaga o resto da linha", () => {
    const out = frameLines("abcdefghij", 5);
    expect(out).toBe("abcde\u001b[0m\u001b[K");
  });
});

describe("renderEpicDetail", () => {
  it("mostra metadados, filhas e o agente trabalhando ao vivo com o relógio", () => {
    const children: TrackerIssue[] = [
      { key: "MTPLK-11", summary: "Subtarefa pronta", status: "Done", type: "Task", category: "done" },
      { key: "MTPLK-12", summary: "Subtarefa andando", status: "Em desenvolvimento", type: "Task", category: "indeterminate" },
    ];
    const v2: HarnessRun = {
      runId: "r1",
      itemKey: "MTPLK-1",
      title: "Pipeline do épico",
      state: "running",
      attempt: 1,
      maxAttempts: 3,
      budgetTokens: 0,
      usedTokens: 1200,
      usedCostUsd: 0.01,
      steps: [
        { id: "t1", tool: "provider-run", input: { title: "Primeira tarefa" }, status: "ok" },
        { id: "t2", tool: "provider-run", input: { title: "Segunda tarefa" }, status: "pending" },
      ],
      createdAt: "2026-12-30T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
    };
    const data: TuiData = {
      records: [record({ epic: "MTPLK-1", status: "running", startedAt: new Date(Date.now() - 125_000).toISOString() })],
      commits: [],
      epics: [epicProgress({})],
      detail: { children, v2runs: [v2] },
    };
    const state = { ...initialTuiState(), view: "detail" as const, detailKey: "MTPLK-1" };
    const out = renderEpicDetail(data, state, Date.now());
    expect(out).toContain("início 10/12/2026");
    expect(out).toContain("ETA 20/01/2027");
    expect(out).toContain("MTPLK-11");
    expect(out).toContain("rodando há 2m05s");
    expect(out).toContain("pipeline v2");
    expect(out).toContain("✓ t1");
    expect(out).toContain("… t2");
  });

  it("a árvore: embaixo de cada filha, os agentes dela e a última mensagem de cada um", () => {
    const children: TrackerIssue[] = [
      { key: "MTPLK-11", summary: "Montar a grade", status: "Em desenvolvimento", type: "Task", category: "indeterminate" },
      { key: "MTPLK-12", summary: "Publicar a campanha", status: "A fazer", type: "Task", category: "new" },
    ];
    const data: TuiData = {
      records: [
        record({ epic: "MTPLK-1", task: "MTPLK-11: montar a grade", agent: "clara", output: "comecei\n grade montada, faltam os testes" }),
        record({ epic: "MTPLK-1", task: "MTPLK-11: conferir preços", agent: "rafa", status: "running", startedAt: new Date(Date.now() - 65_000).toISOString() }),
      ],
      commits: [],
      epics: [epicProgress({})],
      detail: { children, v2runs: [] },
    };
    const state = { ...initialTuiState(), view: "detail" as const, detailKey: "MTPLK-1" };
    const out = renderEpicDetail(data, state, Date.now());
    const filhaIdx = out.indexOf("MTPLK-11");
    const claraIdx = out.indexOf("clara");
    const outraFilhaIdx = out.indexOf("MTPLK-12");
    expect(filhaIdx).toBeGreaterThan(-1);
    expect(claraIdx).toBeGreaterThan(filhaIdx);
    expect(claraIdx).toBeLessThan(outraFilhaIdx);
    expect(out).toContain("grade montada, faltam os testes");
    expect(out).toContain("rodando há 1m05s");
    expect(out).toContain("⎿");
  });

  it("o thinking aparece como ✻ na árvore, e a tecla t abre a tela do thinking", () => {
    const data: TuiData = {
      records: [
        record({ epic: "MTPLK-1", agent: "clara", thinking: "vou mapear a grade antes de codar", output: "grade pronta", status: "running" }),
      ],
      commits: [],
      epics: [epicProgress({})],
      detail: { children: [], v2runs: [] },
    };
    const detail = { ...initialTuiState(), view: "detail" as const, detailKey: "MTPLK-1" };
    const out = renderEpicDetail(data, detail, Date.now());
    expect(out).toContain("✻");
    expect(out).toContain("vou mapear a grade antes de codar");
    const thinkingState = applyKey(detail, "t", ["MTPLK-1"]).state;
    expect(thinkingState.view).toBe("thinking");
    const view = renderTui(data, thinkingState, Date.now());
    expect(view).toContain("THINKING");
    expect(view).toContain("clara");
    expect(view).toContain("vou mapear a grade antes de codar");
    expect(applyKey(thinkingState, "\u001b", ["MTPLK-1"]).state.view).toBe("detail");
  });

  it("Esc durante a espera (Maestro pensando ou comando rodando) devolve a navegação — nunca refém do agente", () => {
    const thinking = { ...initialTuiState(), mode: "thinking" as const };
    expect(applyKey(thinking, "\u001b", []).state.mode).toBe("nav");
    const executing = { ...initialTuiState(), mode: "executing" as const };
    expect(applyKey(executing, "\u001b", []).state.mode).toBe("nav");
  });

  it("o sinal de vida: run rodando mostra há quanto tempo chegou o último sinal, e o silêncio não vira empacado antes do tempo da etapa", () => {
    const fresh = renderEpicDetail(
      { records: [record({ epic: "MTPLK-1", status: "running", startedAt: new Date(Date.now() - 600_000).toISOString(), updatedAt: new Date(Date.now() - 30_000).toISOString() })], commits: [], epics: [epicProgress({})], detail: { children: [], v2runs: [] } },
      { ...initialTuiState(), view: "detail", detailKey: "MTPLK-1" },
      Date.now(),
    );
    expect(fresh).toContain("sinal há 30s");
    expect(fresh).not.toContain("em silêncio");
    const stale = renderEpicDetail(
      { records: [record({ epic: "MTPLK-1", status: "running", startedAt: new Date(Date.now() - 600_000).toISOString(), updatedAt: new Date(Date.now() - 300_000).toISOString() })], commits: [], epics: [epicProgress({})], detail: { children: [], v2runs: [] } },
      { ...initialTuiState(), view: "detail", detailKey: "MTPLK-1" },
      Date.now(),
    );
    expect(stale).toContain("em silêncio há 5m00s");
    expect(stale).not.toContain("empacado");
  });

  it("sem thinking ainda, a tela mostra a atividade (a ferramenta atual) em vez de um vazio", () => {
    const data: TuiData = {
      records: [record({ epic: "MTPLK-1", agent: "dev", status: "running", activity: "Bash: git status --short" })],
      commits: [],
      epics: [epicProgress({})],
      detail: { children: [], v2runs: [] },
    };
    const state = { ...initialTuiState(), view: "thinking" as const, detailKey: "MTPLK-1" };
    const view = renderTui(data, state, Date.now());
    expect(view).toContain("Bash: git status --short");
    expect(view).not.toContain("este provider não expôs thinking neste run");
    const tree = renderEpicDetail(data, { ...initialTuiState(), view: "detail", detailKey: "MTPLK-1" }, Date.now());
    expect(tree).toContain("⎿ Bash: git status --short");
  });
});
