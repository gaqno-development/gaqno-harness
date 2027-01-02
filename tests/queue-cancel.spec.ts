import { describe, expect, it } from "vitest";
import { Coordinators } from "../src/coordinator.js";
import { parseCancelActions, stripActions, type MaestroAction } from "../src/maestro.js";
import { cancelQueued, Scheduler } from "../src/scheduler.js";
import { runOutcome, type RunRecord } from "../src/types.js";

function queue() {
  const saved: RunRecord[] = [];
  const scheduler = new Scheduler({ max: 1, cwd: "/w", run: (_job, _context, onStart) => (onStart(), new Promise<RunRecord>(() => {})) });
  const add = (list: [string, Partial<MaestroAction>?][]) =>
    Promise.all(scheduler.add(list.map(([id, a]) => ({ action: { id, agent: "dev", epic: "PROJX-1", card: "PROJX-2", task: `tarefa ${id}`, ...a }, writes: true, dir: `/w/${id}` }))));
  const told: [string, string][] = [];
  const cancel = (reply: string, by: string, epic?: string) => cancelQueued(scheduler, parseCancelActions(reply).map((c) => ({ ...c, epic: epic ?? c.epic })), by, (r) => void saved.push(r), (e, note) => void told.push([e, note]));
  return { scheduler, saved, add, cancel, told, ids: () => scheduler.waiting().map((w) => w.id) };
}

describe("cancelar despacho na fila", () => {
  it("a) [[cancelar]] do Maestro ou do coordenador cancela pelo id quem espera a vez e tudo o que depende dele", async () => {
    const q = queue();
    await q.add([["base"], ["merge"], ["revisao", { after: ["merge"] }], ["qa", { after: ["revisao"] }], ["outro"]]);
    const reply = "Sem merge agora.\n[[cancelar: id=merge, epico=PROJX-1, motivo=a ordem mudou para sem merge]]";
    expect(stripActions(reply)).toBe("Sem merge agora.");
    expect(parseCancelActions(reply)).toEqual([{ id: "merge", epic: "PROJX-1", reason: "a ordem mudou para sem merge" }]);
    const notes = q.cancel(reply, "coordenador");
    expect(notes[0]).toMatch(/^- ⛔/);
    expect(q.ids()).toEqual(["outro"]);
    expect(q.saved.map((r) => r.task)).toEqual(["tarefa merge", "tarefa revisao", "tarefa qa"]);
  });

  it("b) run que já está em andamento não é cancelado", async () => {
    const q = queue();
    await q.add([["base"], ["merge"]]);
    const notes = q.cancel("[[cancelar: id=base, epico=PROJX-1, motivo=mudou]]", "maestro");
    expect(notes[0]).toMatch(/^- ⚠ .*base.*em andamento/);
    expect(q.saved).toEqual([]);
    expect(q.ids()).toEqual(["merge"]);
  });

  it("c) id inexistente ou de outro épico é recusado com mensagem", async () => {
    const q = queue();
    await q.add([["base"], ["merge"]]);
    const [missing, other] = q.cancel("[[cancelar: id=nada, epico=PROJX-1, motivo=x]]\n[[cancelar: id=merge, epico=PROJX-9, motivo=x]]", "maestro");
    expect(missing).toMatch(/^- ⚠ .*"nada".*não existe/);
    expect(other).toMatch(/^- ⚠ .*"merge".*PROJX-1.*não do PROJX-9/);
    expect(q.ids()).toEqual(["merge"]);
    expect(q.saved).toEqual([]);
  });

  it("d) o cancelamento aparece na TUI e no log do épico, com quem cancelou e o motivo", async () => {
    const q = queue();
    await q.add([["base"], ["merge"]]);
    const [note] = q.cancel("[[cancelar: id=merge, epico=PROJX-1, motivo=a ordem mudou]]", "maestro");
    expect(note).toContain("merge");
    expect(note).toContain("maestro");
    expect(note).toContain("a ordem mudou");
    const [record] = q.saved;
    expect(record).toMatchObject({ agent: "dev", epic: "PROJX-1", card: "PROJX-2", mode: "dispatch" });
    expect(runOutcome(record)).toBe("cancelled");
    expect(record.output).toContain("maestro");
    expect(record.output).toContain("a ordem mudou");
  });

  it("e) a lista JÁ DESPACHADOS do retrato deixa de mostrar o item", async () => {
    const q = queue();
    await q.add([["base"], ["merge"], ["revisao", { after: ["merge"] }]]);
    expect(q.ids()).toEqual(["merge", "revisao"]);
    q.cancel("[[cancelar: id=merge, epico=PROJX-1, motivo=x]]", "coordenador", "PROJX-1");
    expect(q.scheduler.waiting()).toEqual([]);
    expect(q.scheduler.active("PROJX-1")).toBe(true);
  });

  it("f) despacho com depois= para um id cancelado é recusado, inclusive na mesma resposta do cancelamento", async () => {
    const q = queue();
    await q.add([["base"], ["merge"]]);
    q.cancel("[[cancelar: id=merge, epico=PROJX-1, motivo=x]]", "coordenador", "PROJX-1");
    const [qa] = await Promise.allSettled(q.scheduler.add([{ action: { id: "qa", agent: "qa", epic: "PROJX-1", card: "PROJX-2", task: "testar", after: ["merge"] }, writes: false }]));
    expect(qa).toMatchObject({ status: "rejected", reason: { message: expect.stringMatching(/"merge".*cancelado/) } });
    expect(q.ids()).toEqual([]);
  });

  it("g) cancelamento do Maestro avisa o coordenador do épico com quem, id e motivo, e o acorda", async () => {
    const q = queue();
    await q.add([["base"], ["merge"]]);
    const messages: string[] = [];
    const coordinators = new Coordinators({
      maxTurns: 4,
      active: (epic) => q.scheduler.waiting().some((w) => w.epic === epic),
      report: () => {},
      plan: async () => [],
      turn: async (_epic, message) => (messages.push(message), { record: { id: "c", agent: "coordenador", provider: "fake", mode: "run", task: "t", startedAt: "2027-01-02T00:00:00.000Z", durationMs: 1, exitCode: 0, output: "ok", status: "done" }, raw: "ok" }),
    });
    coordinators.adopt("PROJX-1", "c");
    const [note] = cancelQueued(q.scheduler, parseCancelActions("[[cancelar: id=merge, epico=PROJX-1, motivo=a ordem mudou]]"), "maestro", () => {}, (epic, text) => coordinators.news(epic, text, false));
    await coordinators.idle();
    expect(note).toMatch(/^- ⛔/);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/merge[\s\S]*maestro[\s\S]*a ordem mudou/);
  });

  it("h) [[cancelar]] sem id ou com id malformado volta como recusa com mensagem", async () => {
    const q = queue();
    await q.add([["base"], ["merge"]]);
    const notes = q.cancel("[[cancelar: epico=PROJX-1, id=, motivo=x]]\n[[cancelar: ident=merge, epico=PROJX-1, motivo=x]]", "maestro");
    expect(notes).toHaveLength(2);
    for (const note of notes) expect(note).toMatch(/^- ⚠ não cancelei: .*id=/);
    expect(q.ids()).toEqual(["merge"]);
  });

  it("i) o coordenador que cancela recebe a confirmação", async () => {
    const q = queue();
    await q.add([["base"], ["merge"]]);
    q.cancel("[[cancelar: id=merge, epico=PROJX-9, motivo=não precisa]]", "coordenador", "PROJX-1");
    expect(q.told).toEqual([["PROJX-1", expect.stringMatching(/merge.*coordenador.*não precisa/)]]);
  });
});
