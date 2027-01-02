import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckedConnection } from "../src/connections/catalog.js";
import type { DepStatus } from "../src/deps.js";
import { connectionsAnswer, dependenciesAreInstalled } from "../src/doctor/environment.js";
import { diagnose, LOCAL_SECTIONS, needsPerson, renderDiagnosis } from "../src/doctor/index.js";
import { memoryAnswers } from "../src/doctor/memory.js";
import type { Connection, Terminal } from "../src/connections/types.js";
import type { DoctorContext } from "../src/doctor/types.js";
import { slashCommand } from "../src/tui/complete.js";

const DEAD_PID = 2 ** 22 - 7;
const NOW = Date.now();
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const agent = (name: string, provider: string, skills = "") => `---\nname: ${name}\nprovider: ${provider}\n${skills && `skills: ${skills}\n`}---\nVocê é ${name}.\n`;
const run = (id: string, hoursAgo: number, pid: number) => {
  const at = new Date(NOW - hoursAgo * 3_600_000).toISOString();
  return JSON.stringify({ id, agent: "dev", provider: "fake", mode: "dispatch", task: "t", status: "running", pid, startedAt: at, updatedAt: at, durationMs: 0, exitCode: 0, output: "" });
};

function machine(): DoctorContext {
  const root = mkdtempSync(join(tmpdir(), "harness-doctor-"));
  const context = { harnessDir: join(root, "harness"), packagedDir: join(root, "pacote"), runsDir: join(root, "state", "runs"), configDir: join(root, "config"), socketsDir: join(root, "sockets"), repair: true, now: NOW };
  put(join(context.harnessDir, "agents", "dev.md"), agent("dev", "fake"));
  put(join(context.configDir, "config.json"), "{}");
  chmodSync(join(context.configDir, "config.json"), 0o600);
  mkdirSync(context.runsDir, { recursive: true });
  return context;
}

const examine = async (context: DoctorContext) => renderDiagnosis(await diagnose(LOCAL_SECTIONS, context));

describe("doctor", () => {
  it("máquina em ordem não recebe conserto nem aviso", async () => {
    expect(await examine(machine())).toContain("Tudo em ordem.");
  });

  it("conserta o que é seguro, e na segunda vez não há mais nada", async () => {
    const context = machine();
    put(join(context.harnessDir, "agents", "revisor.md"), agent("revisor", "fake", "corte"));
    put(join(context.packagedDir, "skills", "corte", "SKILL.md"), "# Corte");
    chmodSync(join(context.configDir, "config.json"), 0o644);
    put(join(context.runsDir, "velho.json"), run("velho", 30, DEAD_PID));
    put(join(context.runsDir, "quebrado.json"), "{\"id\":");
    put(join(context.runsDir, `a.json.${DEAD_PID}.tmp`), "");
    put(join(context.socketsDir, `mcp-${DEAD_PID}.sock`), "");

    const text = await examine(context);
    expect(text).toContain("5 itens consertados.");
    expect(statSync(join(context.configDir, "config.json")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(context.harnessDir, "skills", "corte", "SKILL.md"))).toBe(true);
    expect(JSON.parse(readFileSync(join(context.runsDir, "velho.json"), "utf8")).status).toBe("cancelled");
    expect(readFileSync(join(context.runsDir, "..", "quarentena", "quebrado.json"), "utf8")).toBe("{\"id\":");
    expect(readdirSync(context.runsDir)).toEqual(["velho.json"]);
    expect(readdirSync(context.socketsDir)).toEqual([]);
    expect(await examine(context)).toContain("Tudo em ordem.");
  });

  it("não toca no que está vivo nem no trabalho recente que ainda pode ser retomado", async () => {
    const context = machine();
    put(join(context.runsDir, "vivo.json"), run("vivo", 30, process.ppid));
    put(join(context.runsDir, "recente.json"), run("recente", 2, DEAD_PID));
    put(join(context.runsDir, `b.json.${process.pid}.tmp`), "");
    expect(await examine(context)).toContain("Tudo em ordem.");
    expect(readdirSync(context.runsDir)).toHaveLength(3);
    for (const id of ["vivo", "recente"]) expect(JSON.parse(readFileSync(join(context.runsDir, `${id}.json`), "utf8")).status).toBe("running");
  });

  it("--dry-run mostra e não muda nada", async () => {
    const context = { ...machine(), repair: false };
    chmodSync(join(context.configDir, "config.json"), 0o644);
    const text = await examine(context);
    expect(text).toContain("1 item que o doctor conserta sem --dry-run");
    expect(statSync(join(context.configDir, "config.json")).mode & 0o777).toBe(0o644);
  });

  it("o que depende da pessoa vem com o próximo passo, e o conteúdo da configuração não aparece", async () => {
    const context = machine();
    put(join(context.configDir, "config.json"), '{"apiToken":"segredo-que-nao-vaza",');
    put(join(context.harnessDir, "agents", "torto.md"), "sem cabeçalho");
    put(join(context.harnessDir, "agents", "x.md"), agent("x", "nao-existe", "sumida"));
    const all = await diagnose(LOCAL_SECTIONS, context);
    const text = renderDiagnosis(all);
    expect(needsPerson(all)).toBe(true);
    for (const part of ["config.json não é um JSON válido", "torto.md", "nao-existe", "falta a skill sumida, usada por x"]) expect(text).toContain(part);
    expect(text).not.toContain("segredo");
  });

  it("uma verificação que falha não derruba as outras", async () => {
    const all = await diagnose([{ title: "Ruim", check: async () => { throw new Error("caiu"); } }, LOCAL_SECTIONS[0]], machine());
    expect(all.map(({ findings }) => findings[0].state)).toEqual(["problem", "ok"]);
  });

  it("conexão que caiu aparece; a opcional nunca ligada, não", async () => {
    const link = (label: string, group: string, health: object) => ({ connection: { id: label, label, group }, health }) as unknown as CheckedConnection;
    const checked = [link("Claude", "agent", { state: "ok", detail: "" }), link("Jira", "board", { state: "ok", detail: "" }), link("PRs", "pulls", { state: "login", detail: "sem conta", linked: true }), link("Ollama", "model", { state: "offline", detail: "fora" })];
    const found = await connectionsAnswer(async () => checked)(machine());
    expect(found.map(({ title }) => title)).toEqual(["PRs: sem conta"]);
  });

  it("instala só o que deps.json pede", async () => {
    const asked: boolean[] = [];
    const ensure = async (_: unknown, install: boolean): Promise<DepStatus[]> => (asked.push(install), [{ name: "plugin@loja", state: install ? "ok" : "falta", detail: "" }, { name: "gh", state: "falta", detail: "" }]);
    expect(await dependenciesAreInstalled(async () => ({ plugins: ["plugin@loja"] }), ensure)(machine())).toEqual([{ state: "fixed", title: "instalei plugin@loja" }]);
    expect(asked).toEqual([false, true]);
    expect(await dependenciesAreInstalled(async () => ({}), ensure)(machine())).toEqual([]);
  });

  it("atende por /doctor e pelo terminal, com saída 1 quando sobra pendência", () => {
    expect(slashCommand("/doctor --dry-run")).toBe("doctor --dry-run");
    const root = join(import.meta.dirname, "..");
    const home = mkdtempSync(join(tmpdir(), "harness-home-"));
    const { stdout, status } = spawnSync(join(root, "node_modules", ".bin", "tsx"), [join(root, "src", "cli.ts"), "doctor", "--dry-run"], {
      cwd: home, encoding: "utf8", timeout: 30_000, env: { HOME: home, PATH: `${dirname(process.execPath)}:/bin:/usr/bin`, XDG_CONFIG_HOME: home, OLLAMA_HOST: "http://127.0.0.1:9" },
    });
    expect(stdout).toContain("falta conectar");
    expect(status).toBe(1);
  }, 40_000);
});

describe("doctor e a memória", () => {
  afterEach(() => vi.unstubAllEnvs());

  function memory(config: string | undefined, startsOn: boolean) {
    const dir = mkdtempSync(join(tmpdir(), "harness-mem-"));
    if (config !== undefined) put(join(dir, "config.toml"), config);
    vi.stubEnv("AI_MEMORY_DATA_DIR", dir);
    const calls: string[] = [];
    let on = false;
    const connection = {
      check: async () => (on ? { state: "ok", detail: "" } : { state: "offline", detail: "" }),
      nextStep: () => ({ label: "ligar", run: async () => void (calls.push("ligar"), (on = startsOn)) }),
    } as unknown as Connection;
    return { calls, check: memoryAnswers(connection, {} as Terminal) };
  }
  const LOCAL = 'bind = "127.0.0.1:1"\n';

  it("liga a que está instalada e não responde, e diz quando não conseguiu", async () => {
    expect((await memory(LOCAL, true).check(machine()))[0].state).toBe("fixed");
    expect((await memory(LOCAL, false).check(machine()))[0]).toMatchObject({ state: "problem", next: expect.stringContaining("não respondeu") });
  });

  it("não liga nada em --dry-run, com servidor de fora, nem para quem nunca configurou", async () => {
    const dry = memory(LOCAL, true);
    expect((await dry.check({ ...machine(), repair: false }))[0].state).toBe("fixable");
    const external = memory(`${LOCAL}server_url = "http://outro"\n`, true);
    expect((await external.check(machine()))[0].title).toContain("http://outro");
    const never = memory(undefined, true);
    expect(await never.check(machine())).toEqual([]);
    expect([...dry.calls, ...external.calls, ...never.calls]).toEqual([]);
  });
});
