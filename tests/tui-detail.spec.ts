import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { HarnessRun, TraceEvent } from "../src/contract.js";
import { visibleWidth } from "../src/theme.js";
import { TraceStore } from "../src/trace.js";
import { decideRun, epicEvents, lastRejection, readWorkDiff } from "../src/tui/detail-data.js";
import { applyDetailKey, detailUi } from "../src/tui/detail-state.js";
import { detailScroll } from "../src/tui/detail-view.js";
import { applyKey, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";

vi.setConfig({ testTimeout: 30_000 }); // git de verdade: com a máquina carregada, 5s não bastam

const v2 = (partial: Partial<HarnessRun>): HarnessRun => ({
  runId: "r1",
  itemKey: "MTPLK-1",
  title: "Grade de preços",
  state: "waiting_approval",
  attempt: 1,
  maxAttempts: 3,
  budgetTokens: 5000,
  usedTokens: 1200,
  usedCostUsd: 0.0123,
  steps: [{ id: "t1", tool: "provider-run", input: { title: "Montar a grade" }, status: "ok", durationMs: 2000 }],
  verifyResults: [{ command: "npm test", code: 0, outputTail: "" }],
  createdAt: "2026-12-30T00:00:00.000Z",
  updatedAt: "2026-12-30T00:00:00.000Z",
  ...partial,
});

const event = (partial: Partial<TraceEvent>): TraceEvent => ({ ts: "2026-12-30T10:00:00.000Z", runId: "r1", type: "note", detail: "evento", ...partial });

const dataWith = (v2runs: HarnessRun[], extra: Partial<NonNullable<TuiData["detail"]>> = {}): TuiData => ({
  records: [],
  commits: [],
  detail: {
    children: [],
    v2runs,
    diff: { cwd: "/repo", stat: [" a.ts | 2 +-"], lines: ["@@ -1 +1 @@", "-velho", "+novo"] },
    events: [],
    ...extra,
  },
});

const open = (): TuiState => ({ ...initialTuiState(), view: "detail", detailKey: "MTPLK-1" });

/** Aperta as teclas como o loop faz: o detalhe primeiro; o que ele não trata cai no applyKey. */
function press(state: TuiState, data: TuiData, keys: string[], height = 40) {
  let s = state;
  let decide: ReturnType<typeof applyDetailKey> extends infer R ? (R extends { decide?: infer D } ? D : never) : never;
  let refresh = false;
  for (const key of keys) {
    const handled = applyDetailKey(s, key, data, detailScroll(data, s, Date.now(), 100, height));
    if (handled) {
      s = handled.state;
      decide = handled.decide;
      refresh = false;
    } else {
      const r = applyKey(s, key, ["MTPLK-1"]);
      s = r.state;
      refresh = r.refresh;
    }
  }
  return { state: s, decide, refresh };
}
const render = (data: TuiData, state: TuiState, height?: number) => renderTui(data, state, Date.now(), 100, height);

describe("abas do detalhe", () => {
  it("1/2/3 trocam a aba, e a [2] traz a quantidade aguardando", () => {
    const data = dataWith([v2({}), v2({ runId: "r2" }), v2({ runId: "r3", state: "done" })], { events: [event({ detail: "plano com 1 tarefa" })] });
    const tree = render(data, open());
    expect(tree).toContain("[1] Árvore");
    expect(tree).toContain("[2] Approval/Diff (2)");
    expect(tree).toContain("AGENTES NO ÉPICO");
    const approval = render(data, press(open(), data, ["2"]).state);
    expect(approval).toContain("VERIFICAÇÕES");
    expect(approval).not.toContain("AGENTES NO ÉPICO");
    expect(render(data, press(open(), data, ["3"]).state)).toContain("plano com 1 tarefa");
    expect(render(data, press(open(), data, ["3", "1"]).state)).toContain("AGENTES NO ÉPICO");
  });

  it("a árvore agrupa as filhas por andamento, não repete aviso de vazio e cabe na largura e na altura", () => {
    const child = (key: string, category: "done" | "indeterminate" | "new") => ({ key, summary: "título longo ".repeat(20), status: "Situação", type: "Task", category });
    const data = dataWith([], { children: [child("E-1", "done"), child("E-2", "new"), child("E-3", "indeterminate")] });
    for (const [w, h] of [[80, 24], [237, 43]] as const) {
      const out = renderTui(data, open(), Date.now(), w, h);
      expect(out.split("\n")).toHaveLength(h);
      for (const l of out.split("\n")) expect(visibleWidth(l)).toBeLessThan(w);
      expect(out).not.toContain("sem agentes");
    }
    const all = render(data, open());
    const order = ["EM ANDAMENTO 1", "E-3", "A FAZER 1", "E-2", "CONCLUÍDAS 1", "E-1"].map((t) => all.indexOf(t));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(-1);
  });

  it("no board as teclas do detalhe não são interceptadas", () => {
    expect(applyDetailKey(initialTuiState(), "2", dataWith([]), { max: 0, page: 1 })).toBeNull();
  });

  it("digitando pro Maestro no detalhe, a e 2 são texto", () => {
    const { state } = press(open(), dataWith([v2({})]), ["2", "i", "a", "2"]);
    expect(state.input).toBe("a2");
    expect(detailUi(state).prompt).toBeUndefined();
  });

  it("abrir outro épico começa na árvore", () => {
    const { state } = press(open(), dataWith([]), ["2"]);
    expect(detailUi({ ...state, detailKey: "MTPLK-2" }).tab).toBe(1);
  });
});

describe("aba [2]: o que se aprova", () => {
  it("mostra passos, verificações com exit code, tokens, custo, mensagem do commit, diretório, stat e diff", () => {
    const data = dataWith([v2({})]);
    const out = render(data, press(open(), data, ["2"]).state);
    for (const text of ["t1", "Montar a grade", "npm test → exit 0", "1200/5000", "US$ 0.0123", "harness(MTPLK-1): Grade de preços", "/repo", "a.ts | 2 +-", "+novo"]) {
      expect(out).toContain(text);
    }
  });

  it("run sem verificação avisa em vez de parecer verificado", () => {
    const data = dataWith([v2({ verifyResults: [] })]);
    expect(render(data, press(open(), data, ["2"]).state)).toContain("nenhuma verificação rodou");
  });

  it("ninguém aguardando: diz isso, a não faz nada e r volta a ser atualizar", () => {
    const data = dataWith([v2({ state: "done" })]);
    const { state } = press(open(), data, ["2", "a"]);
    expect(detailUi(state).prompt).toBeUndefined();
    expect(render(data, state)).toContain("Nenhum run aguardando aprovação");
    expect(press(state, data, ["r"]).refresh).toBe(true);
  });

  it("sequência de escape vinda do diff não chega ao terminal", () => {
    const data = dataWith([v2({})], { diff: { cwd: "/repo", stat: [" a.ts | 1 +"], lines: ["+\u001b[2Jlimpa\ttab"] } });
    const out = render(data, press(open(), data, ["2"]).state);
    expect(out).not.toContain("\u001b[2J");
    expect(out).toContain("limpa  tab");
  });
});

describe("aprovar e rejeitar com segunda confirmação", () => {
  it("a só pergunta; s confirma; qualquer outra tecla desiste", () => {
    const data = dataWith([v2({})]);
    const asked = press(open(), data, ["2", "a"]);
    expect(asked.decide).toBeUndefined();
    const prompt = render(data, asked.state);
    expect(prompt).toContain("Aprovar");
    expect(prompt).toContain("/repo");
    expect(prompt).toContain("MTPLK-1");
    expect(press(asked.state, data, ["s"]).decide).toEqual({ runId: "r1", decision: "approve" });
    const gaveUp = press(asked.state, data, ["a"]);
    expect(gaveUp.decide).toBeUndefined();
    expect(detailUi(gaveUp.state).prompt).toBeUndefined();
  });

  it("r pede o motivo digitado, Enter pede a confirmação e s rejeita", () => {
    const data = dataWith([v2({})]);
    const typed = press(open(), data, ["2", "r", ..."faltou q", "x", "\u007f"]);
    expect(typed.state.quit).toBe(false);
    expect(render(data, typed.state)).toContain("faltou q");
    const confirm = press(typed.state, data, ["\r"]);
    expect(confirm.decide).toBeUndefined();
    expect(press(confirm.state, data, ["s"]).decide).toEqual({ runId: "r1", decision: "reject", reason: "faltou q" });
  });

  it("rejeição sem motivo não avança; Esc desiste sem sair do épico", () => {
    const data = dataWith([v2({})]);
    const empty = press(open(), data, ["2", "r", " ", "\r"]);
    expect(detailUi(empty.state).prompt?.stage).toBe("reason");
    const esc = press(empty.state, data, ["\u001b"]);
    expect(esc.state.view).toBe("detail");
    expect(detailUi(esc.state).prompt).toBeUndefined();
  });

  it("r fora da aba [2] continua sendo atualizar, e o rodapé da [2] avisa", () => {
    const data = dataWith([v2({})]);
    expect(press(open(), data, ["r"]).refresh).toBe(true);
    expect(render(data, open())).toContain("r: atualizar");
    expect(render(data, press(open(), data, ["2"]).state)).toContain("r: rejeitar (nesta aba não atualiza)");
  });

  it("a confirmação vale para o run perguntado, mesmo que a lista mude no meio", () => {
    const asked = press(open(), dataWith([v2({})]), ["2", "a"]);
    expect(press(asked.state, dataWith([v2({ runId: "r0" }), v2({})]), ["s"]).decide?.runId).toBe("r1");
  });

  it("com uma decisão em curso, a não abre outra", () => {
    const data = dataWith([v2({})]);
    const sent = press(open(), data, ["2", "a", "s"]);
    expect(render(data, sent.state)).toContain("em andamento");
    expect(detailUi(press(sent.state, data, ["a"]).state).prompt).toBeUndefined();
  });
});

describe("seleção de run e rolagem", () => {
  const down = "\u001b[B";
  it("↑/↓ trocam o run quando há mais de um, sem passar das pontas", () => {
    const data = dataWith([v2({}), v2({ runId: "r2", title: "Segundo" })]);
    const second = press(open(), data, ["2", down, down]);
    expect(render(data, second.state)).toContain("❯ MTPLK-1 · Segundo");
    expect(press(second.state, data, ["a", "s"]).decide?.runId).toBe("r2");
    expect(press(second.state, data, ["\u001b[A", "a", "s"]).decide?.runId).toBe("r1");
  });

  it("a tela cabe na altura, e rolar leva até o fim do diff sem acumular passos além dele", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `+linha ${i}.`);
    const data = dataWith([v2({})], { diff: { cwd: "/repo", stat: [" a.ts | 1 +"], lines } });
    const top = press(open(), data, ["2"], 30).state;
    expect(render(data, top, 30).split("\n").length).toBeLessThanOrEqual(30);
    expect(render(data, top, 30)).not.toContain("linha 199.");
    const bottom = press(top, data, Array(50).fill("\u001b[6~"), 30).state;
    expect(render(data, bottom, 30)).toContain("linha 199.");
    expect(render(data, press(bottom, data, ["k"], 30).state, 30)).not.toContain("linha 199.");
  });

  it("o log abre no fim, com o evento mais recente visível, e rola para trás", () => {
    const events = Array.from({ length: 100 }, (_, i) => event({ detail: `evento ${i}.` }));
    const data = dataWith([v2({})], { events });
    const log = press(open(), data, ["3"], 30).state;
    expect(render(data, log, 30)).toContain("evento 99.");
    expect(render(data, log, 30)).not.toContain("evento 0.");
    expect(render(data, press(log, data, Array(100).fill("k"), 30).state, 30)).toContain("evento 0.");
  });
});

describe("dados do detalhe", () => {
  const makeStore = async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-detail-"));
    return new TraceStore(join(dir, "v2-runs"), join(dir, "traces"));
  };

  it("rejeitar grava o motivo no trace, e a próxima tentativa do item o encontra", async () => {
    const store = await makeStore();
    await store.save(v2({}));
    const message = await decideRun({ runId: "r1", decision: "reject", reason: "faltou o teste" }, { store, commit: async () => [] });
    expect(message).toContain("failed");
    expect((await store.events("r1")).some((e) => e.type === "approval" && e.detail.includes("faltou o teste"))).toBe(true);
    expect(await lastRejection(store, "MTPLK-1")).toBe("faltou o teste");
    const later = async (run: HarnessRun) => {
      await new Promise((r) => setTimeout(r, 5));
      await store.save(run);
    };
    await later(v2({ runId: "r2", state: "failed" })); // caiu por outro motivo: a rejeição segue valendo
    expect(await lastRejection(store, "MTPLK-1")).toBe("faltou o teste");
    await later(v2({ runId: "r0", state: "done" }));
    expect(await lastRejection(store, "MTPLK-1")).toBeUndefined();
  });

  it("a mesma decisão duas vezes ao mesmo tempo commita uma vez só", async () => {
    const store = await makeStore();
    await store.save(v2({}));
    let commits = 0;
    const commit = async () => {
      commits++;
      await new Promise((r) => setTimeout(r, 20));
      return ["git commit"];
    };
    const results = await Promise.allSettled([1, 2].map(() => decideRun({ runId: "r1", decision: "approve" }, { store, commit })));
    expect(commits).toBe(1);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("junta os eventos dos runs em ordem de tempo", async () => {
    const store = await makeStore();
    await store.emit({ runId: "r1", type: "note", detail: "primeiro" });
    await new Promise((r) => setTimeout(r, 5));
    await store.emit({ runId: "r2", type: "note", detail: "segundo" });
    expect((await epicEvents(store, [v2({ runId: "r2" }), v2({})])).map((e) => e.detail)).toEqual(["primeiro", "segundo"]);
  });

  it("o diff inclui arquivo novo, porque o commit também inclui, e deixa .harness/ de fora", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "harness-diff-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
    git("init", "-q");
    await writeFile(join(cwd, "a.txt"), "velho\n");
    git("add", "a.txt");
    git("-c", "user.email=t@e.dev", "-c", "user.name=T", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "base");
    await writeFile(join(cwd, "a.txt"), "novo\n");
    await writeFile(join(cwd, "criação.txt"), "conteúdo criado\n");
    await mkdir(join(cwd, ".harness"));
    await writeFile(join(cwd, ".harness", "x.json"), "{}");
    await mkdir(join(cwd, "sub"));
    const diff = await readWorkDiff(join(cwd, "sub"));
    expect(diff.stat.join("\n")).toContain("a.txt");
    expect(diff.stat.join("\n")).toContain("criação.txt");
    expect(diff.lines).toContain("+novo");
    expect(diff.lines).toContain("+conteúdo criado");
    expect(JSON.stringify(diff)).not.toContain("x.json");
  });

  it("fora de um repo git, diz que não há o que commitar", async () => {
    const diff = await readWorkDiff(await mkdtemp(join(tmpdir(), "harness-nogit-")));
    expect(diff.lines).toEqual([]);
    expect(diff.error).toContain("não é um repositório git");
  });
});

describe("nada aprova por acidente", () => {
  const waiting = { runId: "r1", itemKey: "E-1", title: "t", state: "waiting_approval", steps: [] } as unknown as HarnessRun;
  const data = { records: [], commits: [], detail: { children: [], v2runs: [waiting] } } as TuiData;
  const open = (patch: Partial<TuiState> = {}): TuiState => ({
    ...initialTuiState(), view: "detail", detailKey: "E-1", detailUi: { key: "E-1", tab: 2, scroll: 0 }, ...patch,
  });
  const feed = (state: TuiState, keys: string[]) => {
    let decided = false;
    for (const key of keys) {
      const detail = applyDetailKey(state, key, data, { max: 0, page: 1 });
      if (detail?.decide) decided = true;
      state = detail ? detail.state : applyKey(state, key, ["E-1"]).state;
    }
    return { state, decided };
  };
  it("a e s digitados à mão aprovam, colados não", () => {
    expect(feed(open(), ["a", "s"]).decided).toBe(true);
    expect(feed(open(), ["\u001b[200~", "a", "s", "\u001b[201~"]).decided).toBe(false);
  });
  it("texto colado no motivo não confirma a rejeição", () => {
    expect(feed(open(), ["r", "x", "\u001b[200~", "\r", "s", "\u001b[201~"]).decided).toBe(false);
  });
  it("com a ajuda aberta, a e s não chegam na aprovação", () => {
    expect(feed(open({ help: true }), ["a", "s"]).decided).toBe(false);
  });
});

describe("junção com a fila de atenção", () => {
  it("Enter numa aprovação abre o épico na aba [2], no run certo", () => {
    let s = applyKey(initialTuiState(), "g", []).state;
    s = applyKey(s, "\r", [], { attentionKeys: ["MTPLK-1"], attentionApprovals: ["r2"] }).state;
    expect(s.detailKey).toBe("MTPLK-1");
    expect(detailUi(s)).toMatchObject({ tab: 2, runId: "r2" });
  });
  it("com a pergunta de cancelar aberta, as teclas das abas não passam na frente", () => {
    const asked = applyKey(open(), "x", [], { cancelTargets: [{ id: "z", label: "dev" }] }).state;
    expect(asked.confirm?.kind).toBe("cancel");
    expect(applyDetailKey(asked, "2", dataWith([v2({})]), { max: 0, page: 1 })).toBeNull();
  });
});
