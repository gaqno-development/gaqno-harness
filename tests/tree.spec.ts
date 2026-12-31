import { describe, expect, it } from "vitest";
import type { TrackerIssue } from "../src/tracker.js";
import { epicTree, lastMessage } from "../src/tree.js";
import type { RunRecord } from "../src/types.js";

const child = (key: string, summary = "filha"): TrackerIssue => ({
  key,
  summary,
  status: "Em desenvolvimento",
  type: "Task",
  category: "indeterminate",
});

const record = (partial: Partial<RunRecord>): RunRecord => ({
  id: "x",
  agent: "dev",
  provider: "fake",
  mode: "dispatch",
  task: "tarefa",
  startedAt: "2026-12-30T10:00:00.000Z",
  durationMs: 1000,
  exitCode: 0,
  output: "",
  ...partial,
});

describe("epicTree (filhas com os subagentes embaixo)", () => {
  it("run entra na filha quando a tarefa cita a chave dela ou o run é da filha", () => {
    const tree = epicTree(
      [child("MTPLK-11"), child("MTPLK-12")],
      [
        record({ epic: "MTPLK-1", task: "MTPLK-11: montar a grade", agent: "clara" }),
        record({ epic: "MTPLK-12", task: "direto na filha", agent: "rafa" }),
        record({ epic: "MTPLK-1", task: "tarefa do épico sem filha", agent: "dev" }),
      ],
      [],
      "MTPLK-1",
    );
    expect(tree.children[0].runs.map((r) => r.agent)).toEqual(["clara"]);
    expect(tree.children[1].runs.map((r) => r.agent)).toEqual(["rafa"]);
    expect(tree.unassigned.map((r) => r.agent)).toEqual(["dev"]);
  });
});

describe("a qual filha o run pertence", () => {
  const child = (key: string) => ({ key, summary: "s", status: "A fazer", type: "Task", category: "new" as const });
  const run = (p: object) => ({ id: "r", agent: "dev", provider: "fake", mode: "dispatch" as const, epic: "E-1", task: "t", startedAt: "2026-12-30T00:00:00.000Z", durationMs: 0, exitCode: 0, output: "", ...p });
  const owner = (p: object) => epicTree([child("E-1"), child("E-11"), child("E-12")].slice(1), [run(p)], [], "E-1").children.find((n) => n.runs.length)?.issue.key;
  it("o card declarado manda; sem ele, a filha citada primeiro, pela chave inteira", () => {
    expect(owner({ card: "E-12", task: "E-11: x" })).toBe("E-12");
    expect(owner({ task: "E-12 antes de E-11" })).toBe("E-12");
    expect(owner({ task: "E-111 é outro card" })).toBeUndefined();
  });
});

describe("lastMessage (a última mensagem do agente)", () => {
  it("pega a última linha não vazia da saída e trunca", () => {
    expect(lastMessage("linha um\n\nlinha dois\n")).toBe("linha dois");
    expect(lastMessage("")).toBe("");
    expect(lastMessage("x".repeat(200)).length).toBeLessThanOrEqual(81);
  });
});
