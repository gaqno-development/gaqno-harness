import { describe, expect, it } from "vitest";
import { boardJql, parseBoards } from "../src/boards.js";
import { fetchBoards } from "../src/epics.js";
import { buildMaestroContext } from "../src/maestro.js";
import { visibleWidth } from "../src/theme.js";
import type { TrackerIssue } from "../src/tracker.js";
import { applyKey, boardKeys, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const issue = (key: string, p: Partial<TrackerIssue> = {}): TrackerIssue => ({ key, summary: `Resumo ${key}`, status: "Aguardando", type: "Chamado", category: "indeterminate", ...p });
const tracker = (search: (jql: string) => Promise<TrackerIssue[]>) => ({ search, listEpicChildren: async (key: string) => (key.startsWith("ABC") ? [issue("ABC-9", { category: "done" }), issue("ABC-8")] : []) }) as unknown as Parameters<typeof fetchBoards>[0];
const BOARDS = parseBoards('[{"projeto":"ABC"},{"projeto":"SUP","nome":"Chamados","tipo":"cards"}]');

describe("boards.json", () => {
  it("cada tipo tem o seu filtro, e o jql próprio não escapa do projeto", () => {
    expect(boardJql(BOARDS[0])).toMatch(/^project = "ABC" AND \(issuetype = Epic/);
    expect(boardJql(BOARDS[1])).toMatch(/^project = "SUP" AND \(issuetype not in subTaskIssueTypes\(\) AND statusCategory != Done/);
    expect(boardJql({ projeto: "ABC", jql: "a = 1 OR b = 2" })).toBe('project = "ABC" AND (a = 1 OR b = 2) ORDER BY updated DESC');
  });
  it("erro de configuração diz o que corrigir", () => {
    expect(parseBoards("")).toEqual([]);
    for (const [text, why] of [["{", "JSON"], ["{}", "lista"], ['[{"projeto":"a b"}]', "projeto"], ['[{"projeto":"A","tipo":"x"}]', "tipo"], ['[{"projeto":"A"},{"projeto":"A"}]', "duas vezes"]]) expect(() => parseBoards(text)).toThrow(why);
  });
  it("um quadro fora do ar não derruba o outro", async () => {
    const read = await fetchBoards(tracker(async (jql) => { if (jql.includes("SUP")) throw new Error("Jira respondeu 403"); return [issue("ABC-1")]; }), BOARDS);
    expect(read.epics.map((e) => [e.epic.key, e.childrenDone, e.childrenTotal])).toEqual([["ABC-1", 1, 2]]);
    expect(read.boards).toEqual([{ projeto: "ABC", nome: "ABC", jql: boardJql(BOARDS[0]) }, { projeto: "SUP", nome: "Chamados", jql: boardJql(BOARDS[1]), error: "projeto SUP: Jira respondeu 403" }]);
  });
  it("o status guarda a JQL que a leitura mandou, com sucesso e com erro", async () => {
    const sent: string[] = [];
    const read = await fetchBoards(tracker(async (jql) => { sent.push(jql); if (jql.includes("SUP")) throw new Error("falhou"); return []; }), BOARDS);
    expect(read.boards.map((b) => b.jql).sort()).toEqual(sent.sort());
    expect(read.boards[1]).toMatchObject({ error: "projeto SUP: falhou", jql: expect.stringMatching(/^project = "SUP"/) });
  });
});

describe("quadros na tela", async () => {
  const read = await fetchBoards(tracker(async (jql) => (jql.includes("SUP") ? [issue("SUP-1"), issue("SUP-2")] : [issue("ABC-1", { type: "Epic" })])), BOARDS);
  const data: TuiData = { records: [], commits: [], ...read };
  const press = (s: TuiState, key: string) => applyKey(s, key, boardKeys(data, s), { boards: ["ABC", "SUP"] }).state;
  it("b passa pelos quadros, e a navegação segue só o que está na tela", () => {
    let s = initialTuiState();
    expect(boardKeys(data, s)).toHaveLength(3);
    s = press(press(s, "b"), "b");
    expect(boardKeys(data, s).sort()).toEqual(["SUP-1", "SUP-2"]);
    expect(press(s, "\r").detailKey).toMatch(/^SUP-/);
    expect(press(s, "b").board).toBeUndefined();
  });
  it("mostra a contagem, o status do card sem filhas, e cabe em qualquer tamanho", () => {
    for (const [w, h] of [[160, 40], [80, 24], [40, 16], [80, 10]] as const) {
      const lines = renderTui(data, { ...initialTuiState(), board: "SUP" }, NOW, w, h).split("\n");
      expect(lines.length).toBeLessThanOrEqual(h);
      for (const l of lines) expect(visibleWidth(l)).toBeLessThan(w);
      if (w >= 80 && h >= 16) expect(lines.join("\n")).toMatch(/Todos 3.*ABC 1.*\[Chamados 2\][\s\S]*SUP-1.*Aguardando/);
    }
    expect(renderTui({ ...data, boards: [{ projeto: "SUP", nome: "Chamados", error: "sem acesso" }] }, initialTuiState(), NOW, 120, 30)).toContain("não li Chamados: sem acesso");
  });
  it("o Maestro sabe que um card sem filhas se trabalha nele mesmo", () => {
    expect(buildMaestroContext({ ...data, now: NOW })).toMatch(/SUP-1.*Chamado sem filhas.*epico=SUP-1/);
  });
});
