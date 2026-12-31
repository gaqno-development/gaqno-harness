import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultCommit } from "../src/commit.js";
import type { HarnessRun } from "../src/contract.js";
import { resumeApproval, runWork } from "../src/loop.js";
import { TraceStore } from "../src/trace.js";
import type { Tracker } from "../src/tracker.js";
import type { Provider } from "../src/types.js";

vi.setConfig({ testTimeout: 30_000 }); // git de verdade: com a máquina carregada, 5s não bastam

const waitingRun: HarnessRun = {
  runId: "r1",
  itemKey: "MTPLK-1",
  title: "Entrega",
  state: "waiting_approval",
  attempt: 1,
  maxAttempts: 3,
  budgetTokens: 0,
  usedTokens: 10,
  usedCostUsd: 0,
  steps: [],
  createdAt: "2026-12-30T00:00:00.000Z",
  updatedAt: "2026-12-30T00:00:00.000Z",
};

/** Repo temporário com o estado do harness DENTRO dele, como no uso real. */
async function makeRepo() {
  const cwd = await mkdtemp(join(tmpdir(), "harness-commit-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  git("config", "user.email", "teste@exemplo.dev");
  git("config", "user.name", "Teste");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", join(cwd, ".git", "hooks"));
  await writeFile(join(cwd, "base.txt"), "base\n");
  git("add", "base.txt");
  git("commit", "-qm", "base");
  await writeFile(join(cwd, "entrega.txt"), "novo\n");
  const store = new TraceStore(join(cwd, ".harness", "v2-runs"), join(cwd, ".harness", "traces"));
  const comments: string[] = [];
  const tracker = { comment: async (key: string) => void comments.push(key) } as unknown as Tracker;
  const hook = join(cwd, ".git", "hooks", "commit-msg");
  const refuse = async () => {
    await mkdir(join(cwd, ".git", "hooks"), { recursive: true });
    await writeFile(hook, "#!/bin/sh\necho 'mensagem fora do padrao' >&2\nexit 1\n");
    await chmod(hook, 0o755);
  };
  const commit = (run: HarnessRun, s: TraceStore) => defaultCommit(run, s, { cwd, tracker });
  return { cwd, git, store, comments, hook, refuse, commit };
}

describe("defaultCommit: hook do git que recusa", () => {
  it("approve: o erro traz a saída do git, nada vai pro tracker e o run segue no gate até a nova tentativa", async () => {
    const { git, store, comments, hook, refuse, commit } = await makeRepo();
    await refuse();
    await store.save({ ...waitingRun });

    await expect(resumeApproval("r1", { decision: "approve" }, { store, commit })).rejects.toThrow(/mensagem fora do padrao/);
    expect(comments).toEqual([]);
    expect((await store.load("r1"))?.state).toBe("waiting_approval");
    expect((await store.events("r1")).some((e) => e.type === "commit")).toBe(false);
    expect((await store.events("r1")).some((e) => e.type === "note" && e.detail.includes("mensagem fora do padrao"))).toBe(true);
    expect(git("rev-list", "--count", "HEAD").trim()).toBe("1");

    await rm(hook);
    const run = await resumeApproval("r1", { decision: "approve" }, { store, commit });
    expect(run?.state).toBe("done");
    expect(comments).toEqual(["MTPLK-1"]);
    expect(git("rev-list", "--count", "HEAD").trim()).toBe("2");
  });

  it("caminho interativo (work): lança, não vira done e guarda a mensagem editada pra nova tentativa", async () => {
    const { cwd, store, comments, refuse, commit } = await makeRepo();
    await refuse();
    const provider: Provider = {
      id: "stub",
      available: async () => ({ ok: true, detail: "" }),
      run: async () => ({ text: "feito", exitCode: 0, durationMs: 1 }),
    };
    await expect(
      runWork(
        { itemKey: "MTPLK-1", title: "Entrega" },
        {
          planner: provider,
          executor: provider,
          agentPrompt: "",
          skills: [],
          store,
          cwd,
          verifyCommands: [],
          runVerify: async () => ({ code: 0, output: "" }),
          approve: async () => ({ decision: "approve", commitMessage: "mensagem editada" }),
          commit,
        },
      ),
    ).rejects.toThrow(/mensagem fora do padrao/);
    const [run] = await store.list();
    expect(run.state).toBe("waiting_approval");
    expect(run.commitMessage).toBe("mensagem editada");
    expect(comments).toEqual([]);
  });
});

describe("defaultCommit: os arquivos do harness ficam fora do commit do usuário", () => {
  it("commita a entrega sem .harness/, nem quando ele já estava no índice", async () => {
    const { git, store, commit } = await makeRepo();
    await store.save({ ...waitingRun });
    git("add", "-A"); // o índice que uma versão antiga deixaria depois de um commit recusado
    await resumeApproval("r1", { decision: "approve" }, { store, commit });
    expect(git("show", "--name-only", "--format=", "HEAD").trim().split("\n")).toEqual(["entrega.txt"]);
  });

  it("só .harness/ mudou: não há commit a fazer", async () => {
    const { cwd, git, store, commit } = await makeRepo();
    await rm(join(cwd, "entrega.txt"));
    await store.save({ ...waitingRun });
    const run = await resumeApproval("r1", { decision: "approve" }, { store, commit });
    expect(run?.diff).toBe("comentário no Jira");
    expect(git("rev-list", "--count", "HEAD").trim()).toBe("1");
  });
});
