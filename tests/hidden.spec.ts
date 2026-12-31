import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { EpicProgress } from "../src/epics.js";
import { hiddenContext, loadHidden, setHidden } from "../src/hidden.js";
import { visibleWidth } from "../src/theme.js";
import { applyKey, boardKeys, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";

const epic = (key: string) => ({ epic: { key, summary: `Resumo ${key}`, status: "Em andamento", type: "Epic", category: "indeterminate" }, childrenDone: 1, childrenTotal: 2 }) as unknown as EpicProgress;
const base: TuiData = { records: [], commits: [], epics: ["ABC-1", "ABC-2", "ABC-3"].map(epic), boards: [{ projeto: "ABC", nome: "ABC" }] };

it("h tira da lista e a seleção segue no vizinho; em H, h devolve", () => {
  const press = (d: TuiData, s: TuiState, key: string) => applyKey(s, key, boardKeys(d, s), { boards: ["ABC"] });
  const first = boardKeys(base, initialTuiState());
  const cut = press(base, initialTuiState(), "h");
  expect(cut.hide).toEqual({ key: first[0], hidden: true });
  const data = { ...base, hidden: [first[0]] };
  expect(boardKeys(data, cut.state)).toEqual(first.slice(1));
  expect(press(data, cut.state, "\r").state.detailKey).toBe(first[1]);
  const shown = press(data, cut.state, "H").state;
  expect(boardKeys(data, shown)).toEqual([first[0]]);
  expect(press(data, shown, "h").hide).toEqual({ key: first[0], hidden: false });
  expect(boardKeys(data, press(data, shown, "H").state)).toEqual(first.slice(1));
  expect(press({ ...base, hidden: first }, initialTuiState(), "h").hide).toBeUndefined();
});

it("a tela conta os ocultos, some com eles da contagem e cabe em qualquer tamanho", () => {
  const data = { ...base, hidden: ["ABC-2"] };
  for (const [w, h] of [[160, 40], [80, 24], [40, 16], [80, 10]] as const)
    for (const showHidden of [false, true]) {
      const lines = renderTui(data, { ...initialTuiState(), showHidden }, Date.now(), w, h).split("\n");
      expect(lines.length).toBeLessThanOrEqual(h);
      for (const l of lines) expect(visibleWidth(l)).toBeLessThan(w);
    }
  const out = renderTui(data, initialTuiState(), Date.now(), 160, 40);
  expect(out).toMatch(/Todos 2.*ABC 2.*Ocultos 1/);
  expect(out).not.toContain("Resumo ABC-2");
  expect(renderTui({ ...data, boards: undefined }, { ...initialTuiState(), showHidden: true }, Date.now(), 160, 40)).toMatch(/Ocultos 1[\s\S]*Resumo ABC-2/);
});

it("fica gravado, sem repetir, e arquivo quebrado não derruba a lista", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "oc-")), "x", "ocultos.json");
  await setHidden(path, "ABC-1", true);
  await setHidden(path, "ABC-1", true);
  expect(await loadHidden(path)).toEqual(["ABC-1"]);
  expect(await setHidden(path, "ABC-1", false)).toEqual([]);
  await writeFile(path, "{");
  expect(await loadHidden(path)).toEqual([]);
  expect(hiddenContext(["ABC-1"])).toMatch(/sem ele pedir.*ABC-1/);
  expect(hiddenContext([])).toBe("");
});
