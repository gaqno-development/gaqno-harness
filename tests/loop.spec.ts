import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePlan } from "../src/plan.js";
import { resumeApproval, runWork, type WorkDeps } from "../src/loop.js";
import { TraceStore } from "../src/trace.js";
import type { Provider } from "../src/types.js";

const stubProvider = (run: Provider["run"]): Provider => ({ id: "stub", available: async () => ({ ok: true, detail: "" }), run });

async function makeDeps(overrides: Partial<WorkDeps>): Promise<{ deps: WorkDeps; store: TraceStore }> {
  const dir = await mkdtemp(join(tmpdir(), "harness-v2-"));
  const store = new TraceStore(join(dir, "runs"), join(dir, "traces"));
  const deps: WorkDeps = {
    planner: stubProvider(async () => ({ text: '{"tasks":[{"id":"t1","title":"Fazer X","acceptance":["passa no teste"]}]}', exitCode: 0, durationMs: 1, tokensUsed: 100 })),
    executor: stubProvider(async () => ({ text: "feito", exitCode: 0, durationMs: 1, tokensUsed: 50 })),
    agentPrompt: "Você é um dev.",
    skills: [],
    store,
    cwd: dir,
    verifyCommands: ["check"],
    runVerify: async () => ({ code: 0, output: "ok" }),
    approve: async () => ({ decision: "approve" }),
    commit: async () => ["git commit"],
    ...overrides,
  };
  return { deps, store };
}

describe("parsePlan", () => {
  it("extrai o JSON mesmo com texto ao redor; sem JSON, vira tarefa única", () => {
    const plan = parsePlan('Claro! {"tasks":[{"id":"a","title":"X","acceptance":["y"]}]} pronto', "fallback");
    expect(plan.tasks[0].id).toBe("a");
    expect(parsePlan("sem json nenhum", "Título").tasks[0].title).toBe("Título");
  });
});

describe("runWork (Control Plane v2)", () => {
  it("caminho feliz: queued→…→done, com trace e snapshot", async () => {
    const { deps, store } = await makeDeps({});
    const run = await runWork({ itemKey: "MTPLK-1", title: "Item de teste" }, deps);
    expect(run.state).toBe("done");
    expect(run.usedTokens).toBe(150);
    expect(run.diff).toContain("git commit");
    const events = await store.events(run.runId);
    expect(events.some((e) => e.type === "state" && e.detail.startsWith("waiting_approval"))).toBe(true);
    expect((await store.load(run.runId))?.state).toBe("done");
  });

  it("verificação que falha uma vez realimenta e passa na segunda (retry)", async () => {
    let calls = 0;
    const { deps } = await makeDeps({
      runVerify: async () => (++calls === 1 ? { code: 1, output: "erro de tipo em x.ts" } : { code: 0, output: "ok" }),
    });
    const run = await runWork({ itemKey: "LOCAL", title: "Retry" }, deps);
    expect(run.state).toBe("done");
    expect(run.attempt).toBe(2);
  });

  it("circuit breaker de orçamento: estoura no planner e falha sem executar", async () => {
    let executorRan = false;
    const { deps } = await makeDeps({
      planner: stubProvider(async () => ({ text: "{}", exitCode: 0, durationMs: 1, tokensUsed: 9999 })),
      executor: stubProvider(async () => {
        executorRan = true;
        return { text: "", exitCode: 0, durationMs: 1 };
      }),
    });
    const run = await runWork({ itemKey: "LOCAL", title: "Budget", budgetTokens: 1000 }, deps);
    expect(run.state).toBe("failed");
    expect(executorRan).toBe(false);
  });

  it("passo que falha é tentado de novo no lugar (com backoff) e o run fecha", async () => {
    let calls = 0;
    const { deps } = await makeDeps({
      executor: stubProvider(async () => {
        calls++;
        return calls === 1 ? { text: "boom", exitCode: 1, durationMs: 1 } : { text: "ok", exitCode: 0, durationMs: 1, tokensUsed: 50 };
      }),
    });
    const run = await runWork({ itemKey: "LOCAL", title: "StepRetry" }, deps);
    expect(run.state).toBe("done");
    expect(calls).toBe(2);
  });

  it("rejeição no Approval Gate vira failed com o motivo no trace", async () => {
    const { deps, store } = await makeDeps({ approve: async () => ({ decision: "reject" }) });
    const run = await runWork({ itemKey: "LOCAL", title: "Gate" }, deps);
    expect(run.state).toBe("failed");
    expect((await store.events(run.runId)).some((e) => e.type === "approval")).toBe(true);
  });

  it("resume: aprovar um run em waiting_approval commita uma vez só (idempotência)", async () => {
    let commits = 0;
    const { deps, store } = await makeDeps({
      approve: async () => {
        throw new Error("defer");
      },
      commit: async (run, s) => {
        const key = `${run.runId}:git-commit`;
        if (await s.alreadyDone(run.runId, key)) return [];
        commits++;
        await s.emit({ runId: run.runId, type: "commit", detail: "git commit", idempotencyKey: key });
        return ["git commit"];
      },
    });
    // Simula o run parado no gate: roda até o approve lançar, capturando o snapshot
    const created = runWork({ itemKey: "LOCAL", title: "Resume" }, deps).catch(() => null);
    await created;
    const listed = await store.list();
    const waiting = listed.find((r) => r.state === "waiting_approval");
    expect(waiting).toBeTruthy();
    const resumed = await resumeApproval(waiting!.runId, { decision: "approve" }, { store, commit: deps.commit });
    expect(resumed?.state).toBe("done");
    expect(commits).toBe(1);
    const again = await resumeApproval(waiting!.runId, { decision: "approve" }, { store, commit: deps.commit });
    expect(again).toBeNull(); // já não está mais no gate
    expect(commits).toBe(1);
  });
});
