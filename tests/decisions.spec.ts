import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseIdeias, setIdeiaEstado } from "../src/ideias.js";
import { parseMaestroActions, workdirFor } from "../src/maestro.js";
import { loadQuestions, parseQuestions, stripQuestions, updateQuestions } from "../src/questions.js";
import { visibleWidth } from "../src/theme.js";
import { applyKey, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";
import { attentionItems } from "../src/tui/attention.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const ts = "2026-12-30T11:50:00.000Z";

describe("perguntas do Maestro", () => {
  const reply = "Texto.\n[[pergunta: Posso usar a pasta com 2 arquivos sem commit? | E-2]]\n[[resolvida: abc-1]]";
  it("a marca vira pergunta e some da fala", () => {
    expect(parseQuestions(reply)).toEqual({ asked: [{ text: "Posso usar a pasta com 2 arquivos sem commit?", key: "E-2" }], solved: ["abc-1"] });
    expect(stripQuestions(reply)).toBe("Texto.");
  });
  it("fica guardada até ser respondida, e repetida não vira duas", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "q-")), "x", "perguntas.json");
    const asked = [{ text: "a?" }, { text: "b?" }];
    await updateQuestions(path, { asked });
    const open = await updateQuestions(path, { asked });
    expect(open.map((q) => q.text)).toEqual(["a?", "b?"]);
    await updateQuestions(path, { solved: [open[0].id] });
    expect((await loadQuestions(path)).map((q) => q.text)).toEqual(["b?"]);
  });

  const question = { id: "q1", text: "Posso despachar o dev?", key: "E-2", ts };
  const data: TuiData = { records: [], commits: [], questions: [question], permissions: [{ key: "r/1", runId: "r", agent: "dev", epic: "E-1", toolName: "Bash", since: ts }] };
  const attention: TuiState = { ...initialTuiState(), view: "attention", attentionSelected: 1 };
  const ctx = { attentionKeys: ["E-1", "E-2"], attentionQuestions: [undefined, question] };

  it("permissão e pergunta aparecem na Atenção, antes do resto, e contam no topo", () => {
    expect(attentionItems(data, NOW).map((i) => i.kind)).toEqual(["permission", "question"]);
    const out = renderTui(data, attention, NOW, 120, 30);
    expect(out).toContain("[Atenção 2]");
    expect(out).toContain("O MAESTRO PERGUNTOU");
    expect(out).toContain("dev pede para usar Bash");
  });
  it("s e n respondem na hora, com a pergunta junto; na outra linha não fazem nada", () => {
    const yes = applyKey(attention, "s", [], ctx);
    expect(yes).toMatchObject({ answered: "q1" });
    expect(yes.submit).toMatch(/^Sim, pode\.[\s\S]*Posso despachar o dev/);
    expect(applyKey(attention, "n", [], ctx).submit).toMatch(/^Não\./);
    expect(applyKey({ ...attention, attentionSelected: 0 }, "s", [], ctx).submit).toBeUndefined();
  });
  it("Enter abre o campo, a resposta escrita sai com a pergunta, e Esc desiste sem responder", () => {
    const typing = applyKey(attention, "\r", [], ctx).state;
    expect(renderTui(data, typing, NOW, 120, 30)).toContain("respondendo: Posso despachar o dev?");
    const sent = applyKey(applyKey(typing, "x", [], ctx).state, "\r", [], ctx);
    expect(sent).toMatchObject({ answered: "q1", state: { replyTo: undefined } });
    expect(sent.submit).toMatch(/^x\n/);
    expect(applyKey(typing, "\u001b", [], ctx).state).toMatchObject({ mode: "nav", replyTo: undefined });
  });
  it("com o Maestro ocupado, a resposta entra na fila", () => {
    const busy = applyKey({ ...attention, maestroPending: 1 }, "s", [], ctx);
    expect(busy).toMatchObject({ answered: "q1", submit: undefined });
    expect(busy.state.queue).toHaveLength(1);
  });
});

describe("decidir ideias pelo teclado", () => {
  const md = "# Ideias\n> dono\n\n## A\n- observação: oa\n- estado: feita\n\n## B\n- observação: ob\n- impacto: alto · esforço: baixo\n- estado: nova\n\n## C\n- observação: oc\n";
  const ideias = parseIdeias(md);
  const data: TuiData = { records: [], commits: [], ideias };
  const view: TuiState = { ...initialTuiState(), view: "ideias" };
  const press = (s: TuiState, key: string) => applyKey(s, key, [], { ideias });

  it("as que esperam decisão vêm primeiro; s aprova e avisa o Maestro, n descarta sem gastar", () => {
    expect(press(view, "s")).toMatchObject({ ideia: { index: 1, titulo: "B", estado: "aprovada" }, submit: expect.stringContaining('ideia "B"') });
    const no = press(press(view, "\u001b[B").state, "n");
    expect(no).toMatchObject({ ideia: { index: 2, titulo: "C", estado: "descartada" } });
    expect(no.submit).toBeUndefined();
  });
  it("grava só a ideia decidida, mesmo sem linha de estado, e recusa se o arquivo mudou", () => {
    const states = (text: string) => parseIdeias(text).map((i) => i.estado);
    expect(states(setIdeiaEstado(md, 1, "B", "aprovada"))).toEqual(["feita", "aprovada", "nova"]);
    expect(states(setIdeiaEstado(md, 2, "C", "descartada"))).toEqual(["feita", "nova", "descartada"]);
    expect(parseIdeias(setIdeiaEstado(md, 1, "B", "aprovada"))[1].impacto).toBe("alto");
    expect(() => setIdeiaEstado(md, 0, "B", "feita")).toThrow("mudou");
  });
  it("a escolhida abre com a evidência e a tela cabe em qualquer tamanho", () => {
    for (const [w, h] of [[120, 30], [80, 24], [60, 14]] as const) {
      const lines = renderTui(data, view, NOW, w, h).split("\n");
      expect(lines.join("\n")).toContain("ob");
      expect(lines.length).toBeLessThanOrEqual(h);
      for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(w);
    }
  });
});

describe("pasta no despacho", () => {
  it("a pasta declarada vence a do épico", () => {
    const [action] = parseMaestroActions("[[dispatch: agente=dev, epico=E-1, card=E-2, pasta=/w/app, tarefa=corrigir a, b]]");
    expect(action).toEqual({ agent: "dev", epic: "E-1", card: "E-2", dir: "/w/app", task: "corrigir a, b" });
    expect(workdirFor(action, { "E-1": "/outra" })).toBe("/w/app");
  });
});
