import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { splashFrames } from "../src/ascii.js";
import { asSaved, ownCosts, RunFiles } from "../src/run-files.js";
import { SlowValue } from "../src/slow-value.js";
import { accent, setColorEnabled, truncateVisible, visibleWidth } from "../src/theme.js";
import { animateLines, clockFrame, pulseAt, spinnerAt } from "../src/tui/animate.js";
import { renderBoardView } from "../src/tui/board-view.js";
import { epicPreview } from "../src/tui/epic-preview.js";
import { homeLines } from "../src/tui/home.js";
import { initialTuiState, type TuiData } from "../src/tui/state.js";
import { runTitle, taskTitle } from "../src/tui/task-title.js";
import type { RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-01-10T12:00:00.000Z");
const run = (over: Partial<RunRecord> = {}): RunRecord =>
  ({ id: "r1", agent: "dev", provider: "claude-code", task: "OBJETIVO: corrigir o login", startedAt: "2026-01-10T11:00:00.000Z", updatedAt: "2026-01-10T11:30:00.000Z", durationMs: 1000, exitCode: 0, status: "done", output: "", epic: "ABC-1", ...over }) as RunRecord;
const epic = (key = "ABC-1") => ({ epic: { key, summary: "Entrada do cliente com nome bem comprido", status: "Em andamento", type: "Epic", category: "indeterminate" }, childrenTotal: 4, childrenDone: 1 }) as unknown as NonNullable<TuiData["epics"]>[number];
const data = (over: Partial<TuiData> = {}): TuiData => ({ records: [], commits: [], ...over }) as TuiData;

afterEach(() => {
  setColorEnabled(false);
  vi.restoreAllMocks();
});

describe("leitura dos registros", () => {
  it("relê só o arquivo que mudou, esquece o apagado e ignora json alheio", () => {
    const dir = mkdtempSync(join(tmpdir(), "runs-"));
    const save = (id: string, over = {}) => writeFileSync(join(dir, `${id}.json`), JSON.stringify(run({ id, ...over })));
    save("a");
    save("b");
    writeFileSync(join(dir, "outro.json"), "[]");
    const files = new RunFiles(dir);
    const [a, b] = files.read();
    expect([a.id, b.id]).toEqual(["a", "b"]);
    save("b", { task: "outra tarefa, maior" });
    const again = files.read();
    expect(again[0]).toBe(a); // o mesmo objeto: não foi relido
    expect(again[1].task).toBe("outra tarefa, maior");
    rmSync(join(dir, "a.json"));
    expect(files.read().map((r) => r.id)).toEqual(["b"]);
  });

  it("conversa retomada: cada run fica só com o que acrescentou ao custo", () => {
    const at = (id: string, costUsd?: number, over = {}) => run({ id, sessionId: "s1", costUsd, ...over });
    const list = [at("a", 1), at("x", 5, { sessionId: "s2" }), at("b", 1.5), at("c"), at("d", 4)];
    expect(ownCosts(list).map((r) => r.costUsd)).toEqual([1, 5, 0.5, undefined, 2.5]);
    // Regravar o que foi lido não pode trocar o acumulado pela diferença.
    expect(ownCosts(list).map(asSaved)).toEqual(list);
    // Quem não acumula vale como veio.
    expect(ownCosts([at("a", 2), at("b", 1)]).map((r) => r.costUsd)).toEqual([2, 1]);
    expect(ownCosts([at("a", 1, { provider: "openai" }), at("b", 3, { provider: "openai" })]).map((r) => r.costUsd)).toEqual([1, 3]);
  });

  it("arquivo pela metade mantém o último bom", () => {
    const dir = mkdtempSync(join(tmpdir(), "runs-"));
    const path = join(dir, "a.json");
    writeFileSync(path, JSON.stringify(run({ id: "a" })));
    const files = new RunFiles(dir);
    files.read();
    writeFileSync(path, '{"id": "a", ');
    utimesSync(path, new Date(), new Date(statSync(path).mtimeMs + 5_000));
    expect(files.read().map((r) => r.id)).toEqual(["a"]);
  });

  it("run em execução cujo dono morreu vira órfão sem o arquivo mudar", () => {
    const dir = mkdtempSync(join(tmpdir(), "runs-"));
    writeFileSync(join(dir, "a.json"), JSON.stringify(run({ id: "a", status: "running", pid: 2 ** 30 } as Partial<RunRecord>)));
    expect(new RunFiles(dir).read()[0].orphan).toBe(true);
  });
});

describe("valor lento", () => {
  it("devolve o último na hora, lê uma vez só por prazo e guarda o erro sem perder o valor", async () => {
    let answer: () => Promise<number> = async () => 1;
    const read = vi.fn(() => answer());
    const slow = new SlowValue(read, 1_000);
    expect(slow.peek()).toBeUndefined();
    expect(slow.loading).toBe(true);
    slow.peek();
    await slow.refresh();
    expect([slow.value, slow.loading, read.mock.calls.length]).toEqual([1, false, 1]);
    slow.peek();
    expect(read).toHaveBeenCalledTimes(1);
    answer = async () => Promise.reject(new Error("fora do ar"));
    slow.peek(Date.now() + 2_000);
    await slow.refresh();
    expect([slow.value, slow.error]).toEqual([1, "fora do ar"]);
    // Falhou agora: espera o prazo antes de insistir.
    slow.peek();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("animação", () => {
  it("anda só nas linhas com a marca que o harness pintou", () => {
    setColorEnabled(true);
    const lines = [`${accent(spinnerAt(0))} lendo`, "⠋ texto de um agente", `${accent(pulseAt(0))} dev`, "parado"];
    const moved = animateLines(lines, 3);
    expect([...moved.keys()]).toEqual([0, 2]);
    expect(moved.get(0)).toBe(`${accent(spinnerAt(3))} lendo`);
    expect(visibleWidth(moved.get(2)!)).toBe(visibleWidth(lines[2]));
    expect(animateLines([...moved.values()], 3).size).toBe(0);
  });

  it("sem cor nada anda, e o quadro sai do relógio", () => {
    expect(animateLines([`${accent(spinnerAt(0))} lendo`], 3).size).toBe(0);
    expect(clockFrame(NOW + 100)).toBe(clockFrame(NOW) + 1);
  });

  it("carregamento rápido não pisca o logo", async () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    expect(await splashFrames("carregando", async () => 7, 150)).toBe(7);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("largura do texto", () => {
  it("o atalho dá a mesma medida e o mesmo corte com cor, acento, moldura e emoji", () => {
    expect(visibleWidth("ação → ██░ ⠋ ─")).toBe(14);
    expect(visibleWidth("e\u0301")).toBe(1);
    expect(visibleWidth("🔑 日本")).toBe(7);
    expect(visibleWidth(truncateVisible("\x1b[1mação longa\x1b[0m 🔑 fim", 6))).toBe(6);
    expect(visibleWidth(truncateVisible("🔑 ação", 4))).toBe(4);
  });
});

describe("título da tarefa", () => {
  it("tira o rótulo e, numa retomada, usa o assunto do run original", () => {
    expect(taskTitle("OBJETIVO: corrigir\no login")).toBe("corrigir o login");
    const back = run({ id: "r2", continues: "r1", task: "[aviso automático do harness, não é o usuário] O harness foi fechado." });
    expect(runTitle(back, [run(), back])).toBe("corrigir o login");
    expect(runTitle(back, [back])).toBe("O harness foi fechado.");
  });
});

describe("conversa ainda vazia", () => {
  it("mostra o que pede a pessoa e uma notícia por card", () => {
    const text = homeLines(data({ records: [run(), run({ id: "r2", updatedAt: "2026-01-10T11:50:00.000Z", task: "a mais nova" }), run({ id: "r3", epic: "ABC-2", exitCode: 1 })], questions: [{ id: "q", key: "ABC-9", text: "Pode publicar?", ts: "2026-01-10T10:00:00.000Z" }] as TuiData["questions"] }), NOW, 100, 40).join("\n");
    expect(text).toContain("Converse com o Maestro");
    expect(text).toContain("Pode publicar?");
    expect(text).toContain("há 10min");
    expect(text).not.toContain("há 30min · corrigir o login\n  ✓ dev ABC-1");
    expect(text.match(/✓ dev ABC-1/g)).toHaveLength(1);
  });

  it("nunca passa da altura nem da largura", () => {
    const d = data({ records: Array.from({ length: 9 }, (_, i) => run({ id: `r${i}`, epic: `ABC-${i}`, task: "x".repeat(300) })) });
    for (const height of [1, 5, 9, 20]) {
      const lines = homeLines(d, NOW, 60, height);
      expect(lines.length).toBeLessThanOrEqual(height);
      for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(60);
    }
  });
});

describe("lista de épicos", () => {
  const draw = (d: TuiData, width = 150, height = 42) => renderBoardView(d, { ...initialTuiState(), view: "board" }, NOW, width, height);

  it("explica o épico escolhido no espaço que sobra, e some quando não sobra", () => {
    const d = data({ epics: [epic()], records: [run()] });
    expect(draw(d)).toContain("── ABC-1");
    expect(draw(d, 80, 16)).not.toContain("── ABC-1");
    expect(epicPreview(d, "ABC-1", NOW, 80, 5)).toEqual([]);
  });

  it("agente que trabalha aparece inteiro e os outros viram número", () => {
    const text = draw(data({ epics: [epic()], records: [run({ agent: "coordenador", status: "running", updatedAt: "2026-01-10T11:59:59.000Z" }), run({ id: "r2" }), run({ id: "r3", agent: "qa" })] }));
    expect(text).toMatch(/[◐◓◑◒] coordenador \+2/);
  });

  it("agente órfão não aparece trabalhando", () => {
    expect(draw(data({ epics: [epic()], records: [run({ status: "running", orphan: true })] }))).not.toMatch(/[◐◓◑◒] dev/);
  });

  it("acesso recusado diz como refazer a conexão", () => {
    expect(draw(data({ epics: [epic()], tracker: { at: NOW, loading: false, error: "Jira respondeu 401 em /x" } }), 250)).toContain("gaqno-harness connect");
  });

  it("diz que está lendo o Jira na primeira abertura e avisa quando ele não responde", () => {
    expect(draw(data({ tracker: { at: 0, loading: true } }))).toContain("lendo os épicos do quadro");
    const down = draw(data({ epics: [epic()], tracker: { at: NOW, loading: false, error: "sem resposta" } }));
    expect(down).toContain("o quadro não respondeu");
    expect(down).toContain("Entrada do cliente");
  });

  it("cabe na tela em todo tamanho", () => {
    const d = data({ epics: Array.from({ length: 7 }, (_, i) => epic(`ABC-${i}`)), records: [run({ status: "running" }), run({ id: "r2" })], tracker: { at: 0, loading: true } });
    for (const [w, h] of [[80, 24], [100, 30], [120, 40], [150, 42], [200, 60]]) {
      const lines = draw(d, w, h).split("\n");
      expect(lines.length).toBeLessThanOrEqual(h);
      for (const l of lines) expect(visibleWidth(l)).toBeLessThan(w);
    }
  });
});
