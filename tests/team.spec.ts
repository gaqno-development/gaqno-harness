import { mkdtempSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAgentFile } from "../src/agents.js";
import { Coordinators } from "../src/coordinator.js";
import { flowNodes } from "../src/flow.js";
import { coordinatorBrief, parseMaestroActions, type MaestroAction } from "../src/maestro.js";
import { runAndRecord } from "../src/run.js";
import { Scheduler, type Settled } from "../src/scheduler.js";
import { epicTree } from "../src/tree.js";
import type { Provider, RunRecord } from "../src/types.js";

const rec = (p: Partial<RunRecord> = {}): RunRecord => ({ id: "r", agent: "dev", provider: "fake", mode: "dispatch", task: "t", epic: "E-1", startedAt: "2026-12-30T10:00:00.000Z", durationMs: 1, exitCode: 0, output: "feito", status: "done", ...p });
const tick = () => new Promise((r) => setTimeout(r, 0));

function harness(max = 4) {
  const running = new Map<string, (r: Partial<RunRecord> | Error) => void>();
  const contexts: Record<string, string> = {};
  const events: Settled[] = [];
  const scheduler = new Scheduler({
    max,
    cwd: "/w",
    run: (job, context, onStart) =>
      new Promise((resolve, reject) => {
        contexts[job.id] = context;
        running.set(job.id, (r) => (running.delete(job.id), r instanceof Error ? reject(r) : resolve(rec(r))));
        onStart();
      }),
    onSettled: (e) => events.push(e),
  });
  const add = (...list: [string, Partial<MaestroAction>?, { dir?: string; writes?: boolean }?][]) =>
    Promise.all(scheduler.add(list.map(([id, a, o]) => ({ action: { id, agent: "dev", epic: "E-1", card: "E-2", task: `tarefa ${id}`, ...a }, writes: o?.writes ?? true, dir: o?.dir ?? `/w/${id}` }))).map((p) => p.catch((e: Error) => `recusado: ${e.message}`)));
  const end = async (id: string, r: Partial<RunRecord> | Error = {}) => (running.get(id)!(r), await tick(), await tick());
  return { scheduler, running, contexts, events, add, end, now: () => [...running.keys()].sort() };
}

describe("escalonador: vários agentes por card", () => {
  it("partes independentes andam juntas, e quem depende começa sozinho com o resultado das duas", async () => {
    const h = harness();
    const notes = await h.add(["api"], ["painel"], ["revisao", { agent: "revisor", after: ["api", "painel"] }]);
    expect(h.now()).toEqual(["api", "painel"]);
    expect(notes[2]).toBe("espera dev (api), dev (painel)");
    expect(h.contexts.painel).toMatch(/AO MESMO TEMPO[\s\S]*tarefa api/);
    await h.end("api", { output: "api pronta" });
    expect(h.events[0]).toMatchObject({ continues: true, dropped: [] });
    expect(h.now()).toEqual(["painel"]);
    await h.end("painel", { output: "painel pronto" });
    expect(h.now()).toEqual(["revisao"]);
    expect(h.contexts.revisao).toMatch(/api pronta[\s\S]*painel pronto/);
    await h.end("revisao");
    expect(h.events.at(-1)).toMatchObject({ continues: false });
  });
  it.each([["falha", { exitCode: 1 }], ["cancelamento", { status: "cancelled" as const }], ["BLOQUEADO", { output: "parecer\nBLOQUEADO: há mudanças" }], ["erro na partida", new Error("sem provider")]])("%s para quem dependia, e só ele", async (_, result) => {
    const h = harness();
    await h.add(["dev"], ["outro"], ["qa", { after: ["dev"] }], ["fim", { after: ["qa"] }]);
    await h.end("dev", result);
    expect(h.events[0].dropped.map((j) => j.id)).toEqual(["qa", "fim"]);
    expect(h.now()).toEqual(["outro"]);
    expect(h.scheduler.waiting()).toEqual([]);
  });
  it("dois que escrevem nunca dividem a pasta; quem só lê divide com quem só lê", async () => {
    const h = harness();
    const dir = "/w/app";
    const notes = await h.add(["a", {}, { dir }], ["b", {}, { dir: `${dir}/` }], ["l1", {}, { dir: "/w/x", writes: false }], ["l2", {}, { dir: "/w/x", writes: false }], ["l3", {}, { dir, writes: false }]);
    expect(h.now()).toEqual(["a", "l1", "l2"]);
    expect(notes[1]).toBe("espera dev (a) liberar a pasta /w/app");
    await h.end("a");
    expect(h.now()).toEqual(["b", "l1", "l2"]);
  });
  it("passou do limite, espera vaga", async () => {
    const h = harness(1);
    expect(await h.add(["a"], ["b"])).toEqual([undefined, "espera vaga: 1 agentes já trabalham"]);
    await h.end("a");
    expect(h.now()).toEqual(["b"]);
  });
  it("dependência inexistente, ciclo e id repetido são recusados em vez de esperar para sempre", async () => {
    const h = harness();
    const notes = await h.add(["a", { after: ["nada"] }], ["b", { after: ["c"] }], ["c", { after: ["b"] }], ["d"], ["d"]);
    expect(notes.map((n) => n?.startsWith("recusado") ?? false)).toEqual([true, true, true, false, true]);
    expect(h.now()).toEqual(["d"]);
  });
  it("o mesmo nome em épicos diferentes não se mistura", async () => {
    const h = harness();
    await h.add(["api"]);
    const [note] = await Promise.all(h.scheduler.add([{ action: { id: "qa", agent: "qa", epic: "E-9", after: ["api"], task: "t" }, writes: false }]).map((p) => p.catch((e: Error) => e.message)));
    expect(note).toContain("não existe");
  });
  it("o plano se escreve no despacho", () => {
    expect(parseMaestroActions("[[dispatch: id=rev, agente=revisor, epico=E-1, card=E-2, depois=api+painel, tarefa=ler, e dizer]]")).toEqual([{ id: "rev", agent: "revisor", epic: "E-1", card: "E-2", after: ["api", "painel"], task: "ler, e dizer" }]);
    // A ordem ao coordenador cita os campos do plano: eles são texto da tarefa.
    expect(parseMaestroActions("[[dispatch: agente=coordenador, epico=E-1, tarefa=três: (1) agente=dev, id=um, pasta=/a; (2) id=dois, depois=um]]")).toEqual([{ agent: "coordenador", epic: "E-1", task: "três: (1) agente=dev, id=um, pasta=/a; (2) id=dois, depois=um" }]);
    expect(parseAgentFile("---\nname: r\nprovider: p\nescreve: nao\n---\nx", "f").readOnly).toBe(true);
    expect(parseAgentFile("---\nname: r\nprovider: p\n---\nx", "f").readOnly).toBeUndefined();
  });
  it("dois agentes iguais no mesmo milissegundo não gravam no mesmo arquivo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "runs-"));
    const provider: Provider = { id: "fake", available: async () => ({ ok: true, detail: "" }), run: async () => (await tick(), { text: "ok [[x]]", exitCode: 0, durationMs: 1 }) };
    let raw = "";
    const records = await Promise.all([1, 2, 3].map((n) => runAndRecord(dir, { agent: "dev", provider, mode: "dispatch", task: `${n}`, prompt: "", cwd: dir, clean: (t) => t.replace(" [[x]]", ""), onRaw: (t) => (raw = t) })));
    expect(new Set(records.map((r) => r.id)).size).toBe(3);
    expect((await readdir(dir)).filter((f) => f.endsWith(".json"))).toHaveLength(3);
    expect([records[0].output, raw]).toEqual(["ok", "ok [[x]]"]);
  });
});

function office(replies: (string | Error)[], maxTurns = 8) {
  const turns: { epic: string; message: string; root?: string }[] = [];
  const reports: RunRecord[] = [];
  const active = new Set<string>();
  let refuse: string[] = [];
  const desk = new Coordinators({
    maxTurns,
    active: (e) => active.has(e),
    report: (r) => reports.push(r),
    turn: async (epic, message, root, onStart) => {
      turns.push({ epic, message, root });
      const reply = replies.shift() ?? "relatório";
      if (reply instanceof Error) throw reply;
      onStart();
      return { record: rec({ id: `c${turns.length}`, agent: "coordenador", epic, output: reply, ...(reply === "cancelado" ? { status: "cancelled" as const } : {}) }), raw: reply };
    },
    plan: async (epic, raw) => {
      if (raw.includes("despacha")) active.add(epic);
      return refuse.splice(0);
    },
  });
  return { desk, turns, reports, active, refuse: (r: string[]) => (refuse = r) };
}

describe("um coordenador por épico", () => {
  it("o time responde a ele, na mesma conversa; o Maestro só recebe o relatório no fim", async () => {
    const o = office(["despacha dev"]);
    await o.desk.order("E-1", "entregue o lote");
    await o.desk.idle();
    expect(o.reports).toEqual([]);
    o.active.delete("E-1");
    o.desk.news("E-1", "dev terminou", false);
    await o.desk.idle();
    expect(o.turns).toEqual([{ epic: "E-1", message: "entregue o lote", root: undefined }, { epic: "E-1", message: "dev terminou", root: "c1" }]);
    expect(o.reports.map((r) => r.output)).toEqual(["relatório"]);
  });
  it("entrega comum espera o resto do time e chega junta; problema acorda na hora", async () => {
    const o = office(["despacha três"]);
    await o.desk.order("E-1", "vai");
    await o.desk.idle();
    o.desk.news("E-1", "a terminou", false);
    await o.desk.idle();
    expect(o.turns).toHaveLength(1);
    o.desk.news("E-1", "b falhou", true);
    await o.desk.idle();
    expect(o.turns[1].message).toBe("a terminou\n\nb falhou");
    expect(o.reports).toEqual([]); // ainda há gente trabalhando
  });
  it("épicos andam ao mesmo tempo, cada um com a própria conversa", async () => {
    const o = office([]);
    await Promise.all([o.desk.order("E-1", "x"), o.desk.order("E-2", "y")]);
    await o.desk.idle();
    expect(o.reports.map((r) => r.epic).sort()).toEqual(["E-1", "E-2"]);
  });
  it("despacho recusado volta para ele corrigir", async () => {
    const o = office(["plano errado"]);
    o.refuse(["- ⚠ tester não existe"]);
    await o.desk.order("E-1", "x");
    await o.desk.idle();
    expect(o.turns[1].message).toContain("tester não existe");
    expect(o.reports).toHaveLength(1);
  });
  it("o limite de rodadas para o laço e avisa; ordem nova renova", async () => {
    const o = office([], 2);
    o.refuse(["- ⚠ a"]);
    await o.desk.order("E-1", "x");
    await o.desk.idle();
    expect(o.turns).toHaveLength(2);
    o.desk.news("E-1", "mais uma", true);
    await o.desk.idle();
    expect(o.turns).toHaveLength(2);
    await o.desk.order("E-1", "siga");
    await o.desk.idle();
    expect(o.turns).toHaveLength(3);
  });
  it("cancelado pela pessoa não vira relatório; sem começar, quem mandou recebe o erro", async () => {
    const o = office(["cancelado", new Error("sem provider")]);
    await o.desk.order("E-1", "x");
    await o.desk.idle();
    expect(o.reports).toEqual([]);
    await expect(o.desk.order("E-1", "y")).rejects.toThrow("sem provider");
  });
  it("no épico ele fica acima do time, sem se misturar com card nem mandar refazer", () => {
    const runs = [rec({ card: "E-2" }), rec({ id: "c", agent: "coordenador", task: "olhe o E-2", startedAt: "2026-12-30T11:00:00.000Z" })];
    const issue = { key: "E-2", summary: "", status: "", type: "", category: "new" as const };
    const tree = epicTree([issue], runs, [], "E-1");
    expect(tree.children[0].runs.map((r) => r.agent)).toEqual(["dev"]);
    expect(tree.unassigned.map((r) => r.agent)).toEqual(["coordenador"]);
    expect(flowNodes(runs, [{ etapa: "C", agentes: ["coordenador", "dev"] }]).find((n) => n.agent === "dev")?.state).toBe("ok");
    expect(coordinatorBrief("E-1", "ordem", "retrato")).toMatch(/responde ao Maestro[\s\S]*retrato[\s\S]*ordem[\s\S]*depois=/);
    // Sem este filtro, cada card pede de novo a mesma permissão operacional.
    expect(coordinatorBrief("E-1", "ordem", "retrato")).toMatch(/operacional você decide[\s\S]*não peça de novo[\s\S]*\[\[pergunta:/);
  });
});
