import { describe, expect, it } from "vitest";
import { AiMemoryClient, epicPageBody, type AiMemoryRunner } from "../src/aimemory.js";
import type { RunRecord } from "../src/types.js";

function stubRunner(handler: (args: string[]) => { code: number; stdout: string }): { runner: AiMemoryRunner; calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    runner: async (args) => {
      calls.push(args);
      return handler(args);
    },
  };
}

describe("AiMemoryClient (o BRAIN via CLI do ai-memory)", () => {
  it("search devolve o texto do servidor; write-page monta os args certos", async () => {
    const { runner, calls } = stubRunner((args) =>
      args[0] === "search" ? { code: 0, stdout: "gaqno/contexto.md — contexto operacional" } : { code: 0, stdout: "ok" },
    );
    const client = new AiMemoryClient(runner);
    expect(await client.search("MTPLK-1")).toContain("contexto operacional");
    expect(await client.writePage("harness/epicos/MTPLK-1.md", "# MTPLK-1")).toBe(true);
    expect(calls[0]).toEqual(["search", "--global", "MTPLK-1"]);
    expect(calls[1]).toEqual(["write-page", "--path", "harness/epicos/MTPLK-1.md", "--body", "# MTPLK-1"]);
  });

  it("servidor fora do ar vira no-op silencioso em tudo", async () => {
    const client = new AiMemoryClient(async () => ({ code: 1, stdout: "" }));
    expect(await client.available()).toBe(false);
    expect(await client.search("x")).toBe("");
    expect(await client.writePage("a.md", "b")).toBe(false);
    const broken = new AiMemoryClient(async () => {
      throw new Error("ENOENT");
    });
    expect(await broken.available()).toBe(false);
    expect(await broken.search("x")).toBe("");
  });

  it("a página do épico se reconstrói dos run records (idempotente)", () => {
    const records = [
      { id: "r1", agent: "dev", provider: "claude-code", mode: "dispatch", epic: "MTPLK-1", task: "Comparar filhas", startedAt: "2026-12-30T10:00:00.000Z", durationMs: 60000, exitCode: 0, output: "comparação pronta" },
      { id: "r2", agent: "dev", provider: "codex", mode: "dispatch", epic: "MTPLK-1", task: "Outra", startedAt: "2026-12-30T11:00:00.000Z", durationMs: 30000, exitCode: 1, output: "falhou" },
      { id: "r3", agent: "dev", provider: "codex", mode: "dispatch", epic: "OUTRO", task: "Fora", startedAt: "2026-12-30T12:00:00.000Z", durationMs: 1, exitCode: 0, output: "x" },
    ] as RunRecord[];
    const body = epicPageBody("MTPLK-1", records);
    expect(body).toContain("# Épico MTPLK-1");
    expect(body).toContain("Comparar filhas");
    expect(body).toContain("comparação pronta");
    expect(body).not.toContain("Fora");
    expect(epicPageBody("MTPLK-1", records)).toBe(body);
  });
});
