import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { CardPull } from "../src/card-facts.js";
import { Coordinators } from "../src/coordinator.js";
import { findGaps, parseScrum, ScrumMaster, type Gap, type ScrumConfig, type ScrumDeps } from "../src/scrum.js";
import type { TrackerIssue } from "../src/tracker.js";
import type { RunRecord } from "../src/types.js";

const cfg: ScrumConfig = { ligado: true, agente: "scrum", intervaloMin: 15, projetos: { DEMO: { ordem: ["A fazer", "Fazendo", "Review", "Pronto", "No ar"], trabalho: "Fazendo", pr: "Review", mesclada: "Pronto" } } };
const T0 = Date.parse("2027-01-01T12:00:00Z");
const issue = (key: string, status: string): TrackerIssue => ({ key, status, summary: "s", type: "Task", category: "indeterminate" });
const pull = (state: CardPull["state"], number = 1, updatedAt = T0): CardPull => ({ repo: "acme/api", number, state, base: "staging", updatedAt });
const run = (p: Partial<RunRecord> = {}) => ({ id: "r", agent: "dev", epic: "DEMO-1", card: "DEMO-2", exitCode: 0, status: "done", output: "", startedAt: "2027-01-01T10:00:00Z", ...p }) as RunRecord;

const gapsOf = (status: string, pulls?: CardPull[], records: RunRecord[] = [], partial = false) =>
  findGaps(cfg, {
    epics: [{ epic: issue("DEMO-1", "Fazendo"), childrenTotal: 1, childrenDone: 0, open: [issue("DEMO-2", status)] }],
    facts: { pulls: new Map(pulls ? [["DEMO-2", { at: T0, value: { list: pulls, cited: 0, partial } }]] : []), flagged: new Map(), questions: [] },
    records,
    writers: ["dev"],
  }).map((g) => `${g.key} ${g.to}`);

describe("card atrás do trabalho", () => {
  it("run de quem escreve, PR aberta e PRs mescladas levam o card cada vez mais longe", () => {
    expect(gapsOf("A fazer", [], [run()])).toEqual(["DEMO-2 Fazendo"]);
    expect(gapsOf("Fazendo", [pull("rascunho")])).toEqual(["DEMO-2 Review"]);
    expect(gapsOf("Review", [pull("mesclada")], [run()])).toEqual(["DEMO-2 Pronto"]);
  });
  it("não volta card, não mexe em coluna nem projeto fora da configuração", () => {
    expect(gapsOf("No ar", [pull("aberta")])).toEqual([]);
    expect(gapsOf("Backlog", [pull("aberta")])).toEqual([]);
    expect(findGaps({ ...cfg, projetos: {} }, { epics: [{ epic: issue("DEMO-1", "A fazer"), childrenTotal: 0, childrenDone: 0 }], facts: { pulls: new Map(), flagged: new Map(), questions: [] }, records: [run({ card: undefined })], writers: ["dev"] })).toEqual([]);
  });
  it("mescladas só valem sem PR aberta, com a busca completa e sem trabalho depois do merge", () => {
    expect(gapsOf("Review", [pull("mesclada"), pull("aberta", 2)])).toEqual([]);
    expect(gapsOf("Review", [pull("mesclada")], [], true)).toEqual([]);
    expect(gapsOf("Review", [pull("mesclada")], [run({ startedAt: "2027-01-01T13:00:00Z" })])).toEqual([]);
    expect(gapsOf("Review", [pull("fechada")])).toEqual([]);
  });
  it("PR não lida não vira prova, e run de quem só lê ou que falhou também não", () => {
    expect(gapsOf("Fazendo", undefined, [run()])).toEqual([]);
    expect(gapsOf("A fazer", [], [run({ agent: "qa" }), run({ exitCode: 1 })])).toEqual([]);
  });
  it("recusa configuração que cita coluna inexistente", () => {
    expect(() => parseScrum({ agente: "s", projetos: { DEMO: { ordem: ["A", "B"], pr: "C" } } })).toThrow(/fora de "ordem"/);
    expect(() => parseScrum({ agente: "s" } as ScrumConfig)).toThrow(/projetos/);
  });
});

let statePath: string;
beforeEach(async () => { statePath = join(await mkdtemp(join(tmpdir(), "scrum-")), "s.json"); });
const gap = (n: number, sign = `s${n}`): Gap => ({ key: `DEMO-${n}`, epic: "DEMO-1", summary: "s", status: "Fazendo", to: "Review", why: "PR em aberto", sign });
function world(p: Partial<ScrumDeps> = {}) {
  const w = { at: T0, gaps: [gap(2)], listening: true, nudged: [] as string[], ran: [] as string[], said: [] as string[] };
  const open = () => new ScrumMaster({ cfg, gaps: async () => w.gaps, nudge: (epic, text) => (w.listening && w.nudged.push(`${epic} ${text}`), w.listening), run: async (task) => (w.ran.push(task), run({ output: "DEMO-2 movido" })), closing: () => false, statePath, onUpdate: (t) => w.said.push(t), now: () => w.at, ...p });
  let master = open();
  return Object.assign(w, { later: async () => { w.at += 15 * 60_000; await master.tick(); }, tick: () => master.tick(), reopen: () => { master.stop(); master = open(); } });
}

describe("cobrança em três passos", () => {
  it("nota, cobra o coordenador, e só então põe o agente, uma vez", async () => {
    const w = world();
    await w.tick();
    expect([w.nudged.length, w.ran.length]).toEqual([0, 0]);
    await w.later();
    expect(w.nudged[0]).toContain("DEMO-2");
    expect(w.ran).toEqual([]);
    await w.later();
    await w.later();
    expect([w.nudged.length, w.ran.length]).toEqual([1, 1]);
    expect(w.ran[0]).toContain("Nunca passe da coluna");
  });
  it("card movido a tempo não chega ao agente; prova nova recomeça a contagem", async () => {
    const w = world();
    await w.tick();
    await w.later();
    w.gaps = [];
    await w.later();
    w.gaps = [gap(2, "outra")];
    await w.later();
    expect(w.ran).toEqual([]);
    await w.later();
    expect(w.nudged).toHaveLength(2);
  });
  it("sem coordenador em atividade vai direto ao agente, todos os cards juntos; e a contagem sobrevive a reabrir", async () => {
    const w = world();
    w.listening = false;
    w.gaps = [gap(2), gap(3)];
    await w.tick();
    w.reopen();
    await w.later();
    expect(w.ran).toHaveLength(1);
    expect(w.ran[0]).toMatch(/DEMO-2[\s\S]*DEMO-3/);
  });
  it("agente bloqueado tenta mais uma vez e para", async () => {
    let tries = 0;
    const w = world({ nudge: () => false, run: async () => (tries++, run({ output: "BLOQUEADO: sem acesso" })) });
    await w.tick();
    for (let i = 0; i < 4; i++) await w.later();
    expect(tries).toBe(2);
  });
  it("leitura que falhou não cobra ninguém; outra janela com a trava também não", async () => {
    const down = world({ gaps: async () => { throw new Error("Jira fora"); } });
    await down.tick();
    expect(down.said).toEqual(["Scrum: não conferi o quadro: Jira fora"]);
    down.reopen();
    await writeFile(`${statePath}.lock`, String(process.ppid));
    const w = world();
    await w.tick();
    await w.later();
    expect([w.nudged, w.ran]).toEqual([[], []]);
  });
});

describe("recado ao coordenador", () => {
  it("só entra com gente trabalhando, e não abre rodada", async () => {
    let active = false;
    let turns = 0;
    const team = new Coordinators({ maxTurns: 8, active: () => active, plan: async () => [], report: () => {}, turn: async () => (turns++, { record: run({ agent: "coordenador" }), raw: "" }) });
    expect(team.nudge("DEMO-1", "oi")).toBe(false);
    await team.order("DEMO-1", "vai");
    await team.idle();
    expect([team.nudge("DEMO-1", "oi"), turns]).toEqual([false, 1]);
    active = true;
    expect(team.nudge("DEMO-1", "oi")).toBe(true);
    await team.idle();
    expect([turns, team.unread()]).toEqual([1, [{ epic: "DEMO-1", news: ["oi"] }]]);
  });
});
