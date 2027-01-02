import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { harnessIsCurrent, isNewer, programsAreCurrent, type PendingUpdate, type Run } from "../src/doctor/updates.js";
import { prepareRelaunch } from "../src/restart.js";
import type { DoctorContext } from "../src/doctor/types.js";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

function context(over: Partial<DoctorContext> = {}): DoctorContext {
  const root = mkdtempSync(join(tmpdir(), "harness-updates-"));
  const dirs = { harnessDir: join(root, "harness"), packagedDir: root, runsDir: join(root, "runs"), configDir: root, socketsDir: join(root, "sockets") };
  for (const dir of [dirs.runsDir, dirs.socketsDir]) mkdirSync(dir);
  return { ...dirs, repair: true, now: Date.now(), ...over };
}

type Answer = string | { code: number; stderr: string } | (() => string);

function machine(answers: Record<string, Answer>) {
  const ran: string[] = [];
  const run: Run = async (command, args) => {
    const line = [command, ...args].join(" ");
    ran.push(line);
    const answer = Object.entries(answers).find(([start]) => line.startsWith(start))?.[1] ?? "";
    if (typeof answer === "object") return { stdout: "", ...answer };
    return { stdout: typeof answer === "function" ? answer() : answer, stderr: "", code: 0 };
  };
  return { ran, run, installed: async (command: string) => command === "codex" };
}

describe("versão dos programas", () => {
  const codex = (update: Answer = "") => {
    let version = "0.180.0";
    return machine({ "codex --version": () => `codex-cli ${version}`, "codex update": typeof update === "string" ? () => ((version = "0.181.0"), update) : update, "npm view @openai/codex": "0.181.0" });
  };

  it("atualiza quem está instalado e mostra de qual versão para qual", async () => {
    const host = codex();
    expect(await programsAreCurrent(host)(context())).toEqual([{ state: "fixed", title: "Codex 0.180.0 → 0.181.0" }]);
    expect(host.ran.every((line) => line.startsWith("codex"))).toBe(true);
    expect(await programsAreCurrent(host)(context())).toEqual([]);
  });

  it("--dry-run só compara, sem atualizar", async () => {
    const host = codex();
    expect(await programsAreCurrent(host)(context({ repair: false }))).toEqual([{ state: "fixable", title: "Codex 0.180.0 → 0.181.0" }]);
    expect(host.ran).not.toContain("codex update");
  });

  it("com agente trabalhando, espera", async () => {
    const host = codex();
    const busy = context();
    const at = new Date().toISOString();
    writeFileSync(join(busy.runsDir, "r.json"), JSON.stringify({ id: "r", agent: "dev", provider: "fake", mode: "dispatch", task: "t", status: "running", pid: process.ppid, startedAt: at, updatedAt: at, durationMs: 0, exitCode: 0, output: "" }));
    expect((await programsAreCurrent(host)(busy))[0]).toMatchObject({ state: "problem", next: expect.stringContaining("1 agente(s) trabalhando") });
    expect(host.ran).not.toContain("codex update");
  });

  it("atualizador que falha vira aviso com o comando", async () => {
    expect((await programsAreCurrent(codex({ code: 1, stderr: "sem permissão" }))(context()))[0]).toEqual({ state: "problem", title: "Codex não se atualizou: sem permissão", next: "rode à mão: codex update" });
  });

  it("compara por número, não por texto", () => {
    expect([isNewer("2.10.0", "2.9.9"), isNewer("2.9.9", "2.10.0"), isNewer("1.0.0", "1.0.0")]).toEqual([true, false, false]);
  });
});

describe("versão do harness", () => {
  const packaged = (commit: string) => {
    const modules = join(mkdtempSync(join(tmpdir(), "harness-npx-")), "node_modules");
    mkdirSync(join(modules, "gaqno-harness"), { recursive: true });
    writeFileSync(join(modules, ".package-lock.json"), JSON.stringify({ packages: { "node_modules/gaqno-harness": { resolved: `git+ssh://git@github.com/x/y.git#${commit}` } } }));
    return join(modules, "gaqno-harness");
  };
  const clone = () => {
    const root = mkdtempSync(join(tmpdir(), "harness-clone-"));
    mkdirSync(join(root, ".git"));
    return root;
  };
  const remote = { "git ls-remote": `${NEW}\tHEAD` };
  const behind = (root: string, more: Record<string, Answer> = {}) => machine({ ...remote, [`git -C ${root} merge-base`]: { code: 1, stderr: "" }, ...more });

  it("pelo npx, avisa só quando há commit novo", async () => {
    expect((await harnessIsCurrent(packaged(OLD), { host: machine(remote) })(context()))[0].next).toContain("npx gaqno-development/gaqno-harness");
    expect(await harnessIsCurrent(packaged(NEW), { host: machine(remote) })(context())).toEqual([]);
  });

  it("clone limpo se atualiza; em dia ou à frente, nada", async () => {
    const root = clone();
    const host = behind(root);
    expect((await harnessIsCurrent(root, { host: host })(context()))[0].state).toBe("fixed");
    expect(host.ran.slice(-3)).toEqual([`git -C ${root} pull --ff-only`, "npm install --no-audit --no-fund", "npm run build"]);
    expect(await harnessIsCurrent(root, { host: machine(remote) })(context())).toEqual([]);
  });

  it("não mexe em clone com mudanças, em commit fixo ou com painel aberto", async () => {
    const root = clone();
    const open = context();
    writeFileSync(join(open.socketsDir, `mcp-${process.pid}.sock`), "");
    const cases: [ReturnType<typeof machine>, DoctorContext, string][] = [
      [behind(root, { [`git -C ${root} status`]: " M a.ts" }), context(), "mudanças suas"],
      [behind(root, { [`git -C ${root} symbolic-ref`]: { code: 1, stderr: "" } }), context(), "commit fixo"],
      [behind(root), open, "feche os outros painéis"],
    ];
    for (const [host, where, text] of cases) {
      expect((await harnessIsCurrent(root, { host: host })(where))[0].next).toContain(text);
      expect(host.ran.join()).not.toContain("pull");
    }
  });

  it("de dentro do painel, o painel que pediu não bloqueia, e a versão nova entra no reinício", async () => {
    const root = clone();
    const inside = context();
    writeFileSync(join(inside.socketsDir, `mcp-${process.pid}.sock`), "");
    const host = behind(root);
    expect(await harnessIsCurrent(root, { host, openPanel: process.pid })(inside)).toEqual([{ state: "fixed", title: expect.stringContaining("ao reiniciar") }]);
    expect(host.ran.join()).not.toContain("pull");
  });

  it("o reinício atualiza antes de reabrir, e reabre mesmo se a atualização falhar", async () => {
    const self = ["node", "cli.js"];
    const update = (over: Partial<PendingUpdate> = {}): PendingUpdate => ({ way: "clone", apply: async () => {}, ...over });
    expect(await prepareRelaunch(async () => undefined, self)).toEqual({ command: "node", args: ["cli.js"], note: "painel reiniciado" });
    expect(await prepareRelaunch(async () => update(), self)).toMatchObject({ command: "node", note: "harness atualizado e reiniciado" });
    expect(await prepareRelaunch(async () => update({ way: "npx" }), self)).toMatchObject({ command: "npx", args: ["--yes", "gaqno-development/gaqno-harness"] });
    expect((await prepareRelaunch(async () => Promise.reject(new Error("fora do ar")), self)).note).toContain("fora do ar");
    expect(await prepareRelaunch(async () => update({ apply: async () => Promise.reject(new Error("sem rede")) }), self)).toMatchObject({ command: "node", note: expect.stringContaining("sem rede") });
  });

  it("instalação de origem desconhecida não consulta nada", async () => {
    const host = machine({});
    expect(await harnessIsCurrent(mkdtempSync(join(tmpdir(), "solto-")), host)(context())).toEqual([]);
    expect(host.ran).toEqual([]);
  });
});
