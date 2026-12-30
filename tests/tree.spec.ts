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

describe("lastMessage (a última mensagem do agente)", () => {
  it("pega a última linha não vazia da saída e trunca", () => {
    expect(lastMessage("linha um\n\nlinha dois\n")).toBe("linha dois");
    expect(lastMessage("")).toBe("");
    expect(lastMessage("x".repeat(200)).length).toBeLessThanOrEqual(81);
  });
});
