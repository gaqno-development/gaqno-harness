import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { agentesPage, memoriaPage } from "../src/info.js";
import { loadLessons, memoryBlock, memoryNews, memoryPath, saveLessons } from "../src/rolememory.js";
import { runAndRecord } from "../src/run.js";
import { continueRun } from "../src/tui/session-data.js";
import type { Provider, RunRecord } from "../src/types.js";

let runs: string;
beforeEach(async () => { runs = join(await mkdtemp(join(tmpdir(), "mem-")), "runs"); });

const provider = (text: string, exitCode = 0, prompts: string[] = []): Provider => ({ id: "claude-code", available: async () => ({ ok: true, detail: "" }), run: async (o: { prompt: string }) => (prompts.push(o.prompt), { text, exitCode, durationMs: 1, sessionId: "s1" }) }) as unknown as Provider;
const go = (epic: string, text: string, exitCode = 0) => runAndRecord(runs, { agent: "coordenador", provider: provider(text, exitCode), mode: "run", epic, task: "t", prompt: "p", cwd: "/tmp" });

describe("memória do papel", () => {
  it("o que um épico aprende chega à instância de outro, e a marca não aparece na resposta", async () => {
    const record = await go("E-1", "Pronto.\n[[memoria: o teste do painel precisa\n de banco]]");
    expect(record.output).toBe("Pronto.");
    const lessons = await loadLessons(runs, "coordenador");
    expect(lessons).toMatchObject([{ from: "E-1", text: "o teste do painel precisa de banco" }]);
    expect(memoryBlock(lessons)).toMatch(/E-1.*precisa de banco/);
    expect(await loadLessons(runs, "dev")).toEqual([]);
  });
  it("instâncias em paralelo não perdem registro, e repetição não duplica", async () => {
    await Promise.all(Array.from({ length: 12 }, (_, i) => go(`E-${i}`, `[[memoria: lição ${i}]]`)));
    await go("E-0", "[[memoria: lição 3]]");
    expect((await loadLessons(runs, "coordenador")).map((l) => l.text).sort()).toEqual(Array.from({ length: 12 }, (_, i) => `lição ${i}`).sort());
    expect((await readFile(memoryPath(runs, "coordenador"), "utf8")).trim().split("\n")).toHaveLength(12);
  });
  it("rodada que falhou não ensina", async () => {
    await go("E-1", "[[memoria: errado]]", 1);
    expect(await loadLessons(runs, "coordenador")).toEqual([]);
  });
  it("quem já estava em conversa recebe só o que os outros registraram depois", async () => {
    const first = await go("E-1", "ok [[memoria: minha]]");
    await saveLessons(runs, "coordenador", "E-9", ["antiga"], new Date(Date.parse(first.startedAt) - 1000));
    await saveLessons(runs, "coordenador", "E-2", ["nova"], new Date(Date.parse(first.startedAt) + 1000));
    const prompts: string[] = [];
    await new Promise<void>((done) => void continueRun(runs, first.id, "siga", { getProvider: () => provider("ok", 0, prompts), onDone: () => done() }));
    expect(prompts[0]).toMatch(/^siga[\s\S]*nova/);
    expect(prompts[0]).not.toMatch(/antiga|minha/);
    expect(memoryNews([], 0, [])).toBe("");
  });
});

describe("aba Agentes", () => {
  const rec = (agent: string, epic: string, status = "running"): RunRecord => ({ id: `${agent}${epic}`, agent, epic, status, provider: "x", mode: "run", task: "", startedAt: "2026-12-30T11:00:00.000Z", durationMs: 1, exitCode: 0, output: "" }) as RunRecord;
  const agent = (name: string) => ({ name, provider: "claude-code", skills: [], prompt: "", file: "" });
  it("lista cada instância, e o coordenador que aguarda o time não aparece como livre", () => {
    const page = agentesPage([agent("coordenador"), agent("dev"), agent("qa")], [rec("coordenador", "E-3"), rec("coordenador", "E-1", "done"), rec("dev", "E-1"), rec("dev", "E-2")], "/a");
    expect(page).toMatch(/\*\*coordenador\*\* \| 2 instâncias/);
    expect(page).toMatch(/coordenador 1 \| trabalhando no E-3[\s\S]*coordenador 2 \| aguardando o time do E-1/);
    expect(page).toMatch(/dev 1 \| trabalhando no E-1[\s\S]*dev 2 \| trabalhando no E-2/);
    expect(page).toMatch(/\*\*qa\*\* \| livre/);
  });
  it("a aba Memória mostra o que cada papel aprendeu e de onde veio", () => {
    expect(memoriaPage({ skills: [], agents: [], records: [], dirs: {}, shared: true, skillsPath: "/s", lessons: [{ agent: "dev", lessons: [{ at: 1, from: "E-1", text: "usar pnpm" }] }] })).toContain("**dev** no E-1: usar pnpm");
  });
});
