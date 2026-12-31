import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { chmod, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { boardRows } from "../src/board.js";
import { processStart } from "../src/children.js";
import { claudeCodeProvider } from "../src/providers.js";
import { prestigeFromRuns } from "../src/roster.js";
import { cancelRunById, ownerState, runAndRecord, waitClosed } from "../src/run.js";
import { runOutcome, type Provider, type RunRecord } from "../src/types.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};
const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8")) as RunRecord;

const record = (partial: Partial<RunRecord>): RunRecord => ({
  id: "x",
  agent: "dev",
  provider: "fake",
  mode: "dispatch",
  task: "t",
  startedAt: new Date().toISOString(),
  durationMs: 10,
  exitCode: 0,
  output: "",
  ...partial,
});

describe.runIf(process.platform === "linux")("cancelamento em 2 estágios (claude falso com neto)", () => {
  const before = { path: process.env.PATH, grace: process.env.HARNESS_KILL_GRACE_MS };
  let dir: string;
  const pids: number[] = [];

  /** Instala um `claude` falso no começo do PATH: um neto no mesmo grupo e outro em sessão própria. */
  const fakeClaude = async (body: string) => {
    await writeFile(
      join(dir, "claude"),
      `#!/usr/bin/env bash\nsleep 120 &\necho $! > ${dir}/neto\nsetsid sleep 120 &\necho $! > ${dir}/isolado\necho $$ > ${dir}/filho\n${body}\n`,
    );
    await chmod(join(dir, "claude"), 0o755);
  };
  const readPids = async () => {
    const found: Record<string, number> = {};
    for (const name of ["filho", "neto", "isolado"]) {
      found[name] = Number(await readFile(join(dir, name), "utf8"));
      pids.push(found[name]);
    }
    return found;
  };
  const start = () => runAndRecord(join(dir, "runs"), { agent: "dev", provider: claudeCodeProvider, mode: "run", task: "t", prompt: "p", cwd: dir });
  const runId = async () => (await readdir(join(dir, "runs")))[0].replace(/\.json$/, "");

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "harness-kill-"));
    process.env.PATH = `${dir}:${before.path}`;
    process.env.HARNESS_KILL_GRACE_MS = "600";
  });
  afterEach(() => {
    process.env.PATH = before.path;
    if (before.grace === undefined) delete process.env.HARNESS_KILL_GRACE_MS;
    else process.env.HARNESS_KILL_GRACE_MS = before.grace;
    for (const pid of pids.splice(0)) if (alive(pid)) process.kill(pid, "SIGKILL");
  });

  it("agente que respeita o SIGINT encerra sozinho e nenhum neto fica órfão", async () => {
    await fakeClaude(`trap 'echo recebi-int; exit 0' INT\nwhile true; do sleep 0.05; done`);
    const promise = start();
    await sleep(400);
    const family = await readPids();
    expect(await cancelRunById(join(dir, "runs"), await runId())).toBe("killed");
    const closed = await promise;
    expect(closed.output).toContain("recebi-int");
    // Saiu com 0 no SIGINT e mesmo assim não é entrega.
    expect(closed.exitCode).toBe(0);
    expect(closed.status).toBe("cancelled");
    expect(runOutcome(closed)).toBe("cancelled");
    await sleep(100);
    expect(Object.entries(family).filter(([, pid]) => alive(pid))).toEqual([]);
  });

  it("agente que ignora o SIGINT leva SIGKILL depois do prazo, com os netos junto", async () => {
    await fakeClaude(`trap '' INT TERM\nwhile true; do sleep 0.05; done`);
    const promise = start();
    await sleep(400);
    const family = await readPids();
    const asked = Date.now();
    await cancelRunById(join(dir, "runs"), await runId());
    await sleep(200);
    expect(alive(family.filho)).toBe(true);
    const closed = await promise;
    expect(Date.now() - asked).toBeGreaterThanOrEqual(550);
    expect(closed.status).toBe("cancelled");
    await sleep(100);
    expect(Object.entries(family).filter(([, pid]) => alive(pid))).toEqual([]);
  });

  it("o record guarda o dono, e o cancelamento de um órfão derruba o agente que sobrou", async () => {
    await fakeClaude(`trap '' INT TERM\nwhile true; do sleep 0.05; done`);
    const survivor = spawn(join(dir, "claude"), [], { stdio: "ignore", detached: true });
    await sleep(300);
    const family = await readPids();
    const runs = await mkdtemp(join(tmpdir(), "harness-orfao-"));
    const orphan = record({ id: "o", status: "running", pid: 2 ** 30, child: { pid: survivor.pid!, start: processStart(survivor.pid!)! } });
    await writeFile(join(runs, "o.json"), JSON.stringify(orphan));
    expect(ownerState(orphan)).toBe("dead");
    expect(await cancelRunById(runs, "o")).toBe("orphan-cleaned");
    await sleep(150);
    expect(Object.entries(family).filter(([, pid]) => alive(pid))).toEqual([]);
    expect((await readJson(join(runs, "o.json"))).status).toBe("cancelled");
  });

  it("PID reaproveitado por outro processo nunca é sinalizado", async () => {
    const innocent: ChildProcess = spawn("sleep", ["30"], { stdio: "ignore" });
    pids.push(innocent.pid!);
    const runs = await mkdtemp(join(tmpdir(), "harness-orfao-"));
    const orphan = record({ id: "o", status: "running", pid: innocent.pid, pidStart: "1", child: { pid: innocent.pid!, start: "1" } });
    await writeFile(join(runs, "o.json"), JSON.stringify(orphan));
    expect(ownerState(orphan)).toBe("dead");
    await cancelRunById(runs, "o");
    await sleep(100);
    expect(alive(innocent.pid!)).toBe(true);
  });
});

describe("cancelamento de run de outro processo", () => {
  it("com o dono vivo, pede o cancelamento a ele em vez de fechar o record por fora", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-dono-"));
    const owner = spawn("sleep", ["30"], { stdio: "ignore" });
    await writeFile(join(dir, "r.json"), JSON.stringify(record({ id: "r", status: "running", pid: owner.pid, pidStart: processStart(owner.pid!) })));
    expect(await cancelRunById(dir, "r")).toBe("requested");
    expect((await readJson(join(dir, "r.json"))).status).toBe("running");
    expect(await readdir(dir)).toContain("r.cancel");
    owner.kill("SIGKILL");
  });

  it("o dono atende o pedido, fecha o record e apaga o arquivo do pedido", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-dono-"));
    const hanging: Provider = {
      id: "fake",
      available: async () => ({ ok: true, detail: "" }),
      run: (input) => new Promise((resolve) => input.onChild?.(() => resolve({ text: "parcial", exitCode: 1, durationMs: 1 }))),
    };
    const promise = runAndRecord(dir, { agent: "dev", provider: hanging, mode: "run", task: "t", prompt: "p", cwd: dir });
    await sleep(50);
    const id = (await readdir(dir))[0].replace(/\.json$/, "");
    await writeFile(join(dir, `${id}.cancel`), "");
    expect(await waitClosed(dir, id, 3_000)).toBe(true);
    expect((await promise).status).toBe("cancelled");
    expect((await readdir(dir)).sort()).toEqual([`${id}.json`, `${id}.jsonl`]); // record e transcrição ficam; o pedido some
  });
});

describe("cancelled é estado terminal próprio", () => {
  it("runOutcome separa rodando, entrega, falha e cancelado, inclusive nos records antigos", () => {
    expect(runOutcome(record({ status: "running" }))).toBe("running");
    expect(runOutcome(record({}))).toBe("ok");
    expect(runOutcome(record({ status: "done", exitCode: 3 }))).toBe("failed");
    expect(runOutcome(record({ status: "cancelled", exitCode: 1 }))).toBe("cancelled");
    expect(runOutcome(record({ status: "done", cancelled: true, exitCode: 0 }))).toBe("cancelled");
  });

  it("não pontua no roster nem conta como entrega ou pendência no board local", () => {
    const runs = [record({ epic: "L" }), record({ epic: "L", status: "cancelled", exitCode: 0 }), record({ epic: "L", status: "done", cancelled: true })];
    expect(prestigeFromRuns(runs).get("dev")).toBe(10);
    expect(boardRows(runs)[0]).toMatchObject({ done: 1, total: 1 });
  });

  it("provider que lança fecha o record como falha em vez de deixar preso em running", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-erro-"));
    const broken: Provider = { id: "fake", available: async () => ({ ok: true, detail: "" }), run: async () => Promise.reject(new Error("sem rede")) };
    await expect(runAndRecord(dir, { agent: "dev", provider: broken, mode: "run", task: "t", prompt: "p", cwd: dir })).rejects.toThrow("sem rede");
    const saved = await readJson(join(dir, (await readdir(dir))[0]));
    expect(runOutcome(saved)).toBe("failed");
    expect(saved.output).toContain("sem rede");
  });
});
