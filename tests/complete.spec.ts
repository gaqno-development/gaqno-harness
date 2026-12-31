import { describe, expect, it } from "vitest";
import { claudeParser, type TranscriptEvent } from "../src/transcript.js";
import { applyKey, completionAt, initialTuiState, renderTui, sessionKeyContext, slashCommand, tasksOf, type KeyResult, type TuiData, type TuiState } from "../src/tui.js";
import type { RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");
const source = { files: ["src/tui/loop.ts", "src/loop.ts", "docs/loops.md", "README.md"], agents: ["dev", "revisor"] };
const ENTER = "\r";
const DOWN = "\u001b[B";
const ESC = "\u001b";

function press(keys: string[], data: TuiData = { records: [], commits: [], completion: source }, state: TuiState = { ...initialTuiState(), view: "session" }): KeyResult {
  let result: KeyResult = { state, refresh: false };
  for (const k of keys) result = applyKey(result.state, k, [], { session: sessionKeyContext(data, result.state, NOW, 100, 30) });
  return result;
}

describe("autocompletar", () => {
  it("/ no começo sugere comandos; no meio do texto, não", () => {
    expect(completionAt("/st", undefined, source)?.items.map((i) => i.value)).toEqual(["/status", "/stop "]);
    expect(completionAt("veja /st", undefined, source)).toBeUndefined();
  });

  it("@ ordena por nome do arquivo e troca só o trecho antes do cursor", () => {
    expect(completionAt("leia @loop", undefined, source)?.items.map((i) => i.value.trim())).toEqual(["@src/loop.ts", "@docs/loops.md", "@src/tui/loop.ts"]);
    expect(completionAt("fale com a@loop", undefined, source)).toBeUndefined(); // e-mail não é citação
    const { state } = press([..."é @read", "\t"]);
    expect(state.input).toBe("é @README.md ");
    expect(state.view).toBe("session"); // Tab completou, não foi pro board
  });

  it("depois de /dispatch sugere os agentes", () => {
    expect(completionAt("/dispatch re", undefined, source)?.items[0].value).toBe("revisor ");
    expect(completionAt("/status re", undefined, source)).toBeUndefined();
  });

  it("↓ e Enter escolhem sem enviar; Esc fecha e devolve o Enter ao envio", () => {
    const picked = press([..."@loop", DOWN, ENTER]);
    expect(picked.submit).toBeUndefined();
    expect(picked.state.input).toBe("@docs/loops.md ");
    const closed = press([..."@loop", ESC, ENTER]);
    expect(closed.submit).toBe("@loop");
  });

  it("comando completo roda no harness e o console volta para a conversa", () => {
    const sent = press([..."/status", ENTER]);
    expect(sent.command).toBe("status");
    expect(sent.submit).toBeUndefined();
    expect(sent.state).toMatchObject({ mode: "executing", input: "" });
    const console_: TuiState = { ...sent.state, mode: "nav", view: "console", output: { title: "", lines: [] } };
    expect(applyKey(console_, ESC, []).state.view).toBe("session");
  });

  it("texto que só parece comando continua sendo conversa", () => {
    expect(slashCommand("/home/x quebrou")).toBeUndefined();
    expect(slashCommand("/statusx")).toBeUndefined();
    expect(press([..."/home/x quebrou", ENTER]).submit).toBe("/home/x quebrou");
  });

  it("o menu aparece no lugar da lista e o quadro continua cabendo", () => {
    const data: TuiData = { records: [], commits: [], completion: source };
    const { state } = press([..."/"], data);
    for (const h of [10, 24]) {
      const out = renderTui(data, state, NOW, 80, h);
      expect(out).toContain("/status");
      expect(out.split("\n").length).toBeLessThanOrEqual(h);
    }
  });
});

describe("tarefas do agente ao vivo", () => {
  const use = (id: string, name: string, input: object) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
  const reply = (id: string, extra: object, error = false) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok", is_error: error }] }, tool_use_result: extra });
  const parse = (lines: string[]): TranscriptEvent[] => { const p = claudeParser(); return lines.flatMap((l) => p.push(l)); };
  const stream = [
    use("a", "TaskCreate", { subject: "Ler", description: "x" }), reply("a", { task: { id: "1", subject: "Ler" } }),
    use("b", "TaskCreate", { subject: "Escrever", description: "x" }), reply("b", { task: { id: "2", subject: "Escrever" } }),
    use("c", "TaskUpdate", { taskId: "1", status: "completed" }), reply("c", { success: true, taskId: "1" }),
    use("d", "TaskUpdate", { taskId: "2", status: "in_progress" }), reply("d", { success: true, taskId: "2" }),
  ];

  it("vira lista, não linha de ferramenta", () => {
    const events = parse(stream);
    expect(events.every((e) => e.t === "task")).toBe(true);
    expect(tasksOf(events)).toEqual([{ id: "1", title: "Ler", status: "completed" }, { id: "2", title: "Escrever", status: "in_progress" }]);
  });

  it("chamada que o CLI recusou não muda a lista", () => {
    const events = parse([...stream, use("e", "TaskUpdate", { taskId: "2", status: "completed" }), reply("e", {}, true), use("f", "TaskUpdate", { taskId: "1", status: "deleted" }), reply("f", { success: true })]);
    expect(tasksOf(events)).toEqual([{ id: "2", title: "Escrever", status: "in_progress" }]);
  });

  it("aparece na conversa do agente e some quando tudo terminou", () => {
    const run = (status: "running" | "done"): RunRecord => ({ id: "dev", agent: "dev", provider: "claude-code", mode: "dispatch", task: "t", startedAt: "2026-01-01T11:59:00.000Z", updatedAt: "2026-01-01T11:59:59.000Z", durationMs: 1, exitCode: 0, output: "", status });
    const draw = (status: "running" | "done", events: TranscriptEvent[], h = 24) => {
      const records = [run(status)];
      const s = initialTuiState();
      return renderTui({ records, commits: [], sessions: { records, transcripts: { dev: events }, main: [] } }, { ...s, view: "session", session: { ...s.session, open: "dev" } }, NOW, 80, h);
    };
    const events = parse(stream);
    expect(draw("running", events)).toContain("tarefas 1/2");
    expect(draw("done", events)).toContain("tarefas 1/2"); // parou com tarefa em aberto: isso interessa
    expect(draw("done", [...events, { t: "task", id: "2", status: "completed" }])).not.toContain("tarefas");
    for (const h of [8, 12, 24]) expect(draw("running", events, h).split("\n").length).toBeLessThanOrEqual(h);
  });
});
