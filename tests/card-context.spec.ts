import { describe, expect, it } from "vitest";
import type { CardFacts, CardPull } from "../src/card-facts.js";
import type { EpicProgress } from "../src/epics.js";
import { buildMaestroContext } from "../src/maestro.js";
import type { TrackerIssue } from "../src/tracker.js";
import type { RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-12-31T04:30:00.000Z"); // 01:30 em Brasília
const issue = (key: string, partial: Partial<TrackerIssue> = {}): TrackerIssue => ({ key, summary: `Resumo ${key}`, status: "Em desenvolvimento", type: "Task", category: "indeterminate", updated: "2026-12-08T19:51:07.000-0300", ...partial });
const epicOf = (...open: TrackerIssue[]): EpicProgress => ({ epic: issue("DEMO-1", { type: "Epic" }), childrenTotal: open.length, childrenDone: 0, open });
const run = (partial: Partial<RunRecord>): RunRecord => ({ id: "r", agent: "dev", provider: "fake", mode: "dispatch", epic: "DEMO-1", card: "DEMO-2", task: "t", startedAt: "2026-12-31T03:00:00.000Z", updatedAt: "2026-12-31T03:10:00.000Z", durationMs: 1, exitCode: 0, status: "done", output: "Pronto.", ...partial });
const pull = (number: number, partial: Partial<CardPull> = {}): CardPull => ({ repo: "acme/api", number, state: "aberta", base: "staging", updatedAt: Date.parse("2026-12-20T12:00:00.000Z"), ...partial });
const facts = (list: CardPull[] = [], partial: Partial<CardFacts> = {}): CardFacts => {
  const all = <T>(value: T) => new Map(["DEMO-1", "DEMO-2"].map((key) => [key, { at: NOW, value }]));
  return { pulls: all({ list, cited: 0, partial: false }), flagged: all(false), questions: [], ...partial };
};
/** A linha que vem logo abaixo do card. */
const line = (records: RunRecord[], cards: CardFacts, card = issue("DEMO-2")) => {
  const lines = buildMaestroContext({ epics: [epicOf(card)], records, cards, now: NOW }).split("\n");
  return lines[lines.findIndex((l) => l.startsWith("    - DEMO-2")) + 1].trim();
};

describe("movimentação, PR e impedimento de cada card", () => {
  it("card ativo: vale o sinal mais novo, em horário de Brasília e com a origem", () => {
    expect(line([run({ status: "running" })], facts([pull(7)]))).toBe("última movimentação: 31/12 00:10 (run de dev) · PR: api#7 aberta → staging · impedimento: não registrado");
    expect(line([run({})], facts([pull(7, { updatedAt: Date.parse("2026-12-31T04:00:00.000Z") })]))).toContain("31/12 01:00 (PR api#7)");
  });
  it("sem movimentação recente mostra a data e não chama o card de parado", () => {
    const text = line([], facts());
    expect(text).toBe("última movimentação: 08/12 19:51 (mudança no Jira) · PR: não registrado · impedimento: não registrado");
    expect(line([], facts(), issue("DEMO-2", { updated: "2025-12-08T19:51:07.000-0300" }))).toContain("08/12/2025 19:51");
    expect(line([], facts(), issue("DEMO-2", { updated: undefined }))).toContain("última movimentação: não registrada");
  });
  it("run de outro card do épico não conta", () => {
    expect(line([run({ card: "DEMO-3" }), run({ card: undefined })], facts())).toContain("(mudança no Jira)");
  });
  it("PR que só cita o card não vira PR dele", () => {
    const cards = facts();
    cards.pulls.set("DEMO-2", { at: NOW, value: { list: [], cited: 2, partial: false } });
    expect(line([], cards)).toContain("PR: não registrado (citado em 2)");
  });
  it("mais de um PR: abertos primeiro, no máximo três, e o resto contado", () => {
    const at = (day: number) => Date.parse(`2026-12-${day}T12:00:00.000Z`);
    const list = [pull(1, { state: "mesclada", base: "main", updatedAt: at(28) }), pull(2, { updatedAt: at(10) }), pull(3, { repo: "acme/panel", state: "rascunho", updatedAt: at(12) }), pull(4, { state: "fechada", updatedAt: at(9) })];
    expect(line([], facts(list))).toContain("PR: panel#3 rascunho → staging, api#2 aberta → staging, api#1 mesclada → main, +1 ·");
    const cards = facts(list);
    cards.pulls.get("DEMO-2")!.value.partial = true;
    expect(line([], cards)).toContain("+1 ou mais ·");
  });
  it("impedimento traz a origem: relatório, pergunta e marcação no Jira", () => {
    const cards = facts([], { questions: [{ id: "q1", text: "Posso cadastrar as fontes?\nSão duas.", key: "DEMO-2", ts: "2026-12-31T03:52:30.355Z" }] });
    cards.flagged.set("DEMO-2", { at: NOW, value: true });
    const text = line([run({ agent: "qa", verdict: "bloqueado", summary: "BLOQUEADO: renove a sessão." })], cards);
    expect(text).toContain("impedimento: relatório de qa em 31/12 00:10: BLOQUEADO: renove a sessão.; pergunta aberta ao usuário desde 31/12 00:52: Posso cadastrar as fontes? São duas.; marcado no Jira");
  });
  it("o relatório BLOQUEADO vale até o mesmo agente concluir de novo", () => {
    const blocked = run({ agent: "qa", verdict: "bloqueado", summary: "BLOQUEADO: x" });
    const later = { startedAt: "2026-12-31T04:00:00.000Z", updatedAt: "2026-12-31T04:10:00.000Z" };
    expect(line([blocked, run({ agent: "dev", ...later })], facts())).toContain("relatório de qa");
    expect(line([blocked, run({ agent: "qa", exitCode: 1, ...later })], facts())).toContain("relatório de qa");
    expect(line([blocked, run({ agent: "qa", ...later })], facts())).toContain("impedimento: não registrado");
    expect(line([run({ agent: "qa", output: "BLOQUEADO: falta acesso.", verdict: undefined })], facts())).toContain("BLOQUEADO: falta acesso.");
    expect(line([run({ agent: "revisor", verdict: "mudanças" })], facts())).toContain("impedimento: não registrado");
  });
  it("consulta que falhou é não consultado, nunca ausência", () => {
    const failed = facts([], { pulls: new Map(), flagged: new Map() });
    expect(line([], failed)).toBe("última movimentação: 08/12 19:51 (mudança no Jira; PR não consultado) · PR: não consultado · impedimento: marcação no Jira não consultada");
    expect(line([], failed, issue("DEMO-2", { updated: undefined }))).toContain("última movimentação: não consultada");
    const asked = { ...failed, questions: [{ id: "q", text: "Pode?", key: "DEMO-2", ts: "2026-12-31T03:52:30.355Z" }] };
    expect(line([], asked)).toMatch(/pergunta aberta ao usuário.*Pode\?; marcação no Jira não consultada$/);
  });
  it("dado guardado de antes diz a hora da leitura", () => {
    const old = facts([pull(7)]);
    old.pulls.get("DEMO-2")!.at = NOW - 60 * 60_000;
    expect(line([], old)).toContain("api#7 aberta → staging (lido às 00:30)");
  });
  it("card sem filhas e o próprio épico também têm a linha", () => {
    const ctx = buildMaestroContext({ epics: [epicOf()], records: [run({ card: undefined, agent: "coordenador" })], cards: facts(), now: NOW });
    expect(ctx).toMatch(/- DEMO-1 .*\n {4}última movimentação: 31\/12 00:10 \(run de coordenador\)/);
  });
  it("sem os dados novos o retrato fica como era", () => {
    expect(buildMaestroContext({ epics: [epicOf(issue("DEMO-2"))], records: [], now: NOW })).not.toContain("última movimentação");
  });
});

describe("leitura do Jira que falhou", () => {
  it("quadro não lido aparece com o motivo, sem parecer quadro vazio", () => {
    const ctx = buildMaestroContext({ epics: [], records: [], now: NOW, unread: ["Chamados: Jira respondeu 403"] });
    expect(ctx).toContain("- não consultado: Chamados: Jira respondeu 403");
    expect(ctx).not.toContain("sem épicos");
  });
});
