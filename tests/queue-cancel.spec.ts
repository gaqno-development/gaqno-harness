import { describe, expect, it } from "vitest";
import { parseCancelActions, stripActions, type MaestroAction } from "../src/maestro.js";
import { cancelQueued, Scheduler } from "../src/scheduler.js";
import { runOutcome, type RunRecord } from "../src/types.js";

function queue() {
  const saved: RunRecord[] = [];
  const scheduler = new Scheduler({ max: 1, cwd: "/w", run: (_job, _context, onStart) => (onStart(), new Promise<RunRecord>(() => {})) });
  const add = (list: [string, Partial<MaestroAction>?][]) =>
    Promise.all(scheduler.add(list.map(([id, a]) => ({ action: { id, agent: "dev", epic: "PROJX-1", card: "PROJX-2", task: `tarefa ${id}`, ...a }, writes: true, dir: `/w/${id}` }))));
  const cancel = (reply: string, by: string, epic?: string) => cancelQueued(scheduler, parseCancelActions(reply).map((c) => ({ ...c, epic: epic ?? c.epic })), by, (r) => void saved.push(r));
  return { scheduler, saved, add, cancel, ids: () => scheduler.waiting().map((w) => w.id) };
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
});
