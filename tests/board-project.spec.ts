import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Terminal } from "../src/connections/types.js";
import { activeEpicSource, recordsOf } from "../src/epic-source.js";
import { fetchProject } from "../src/epics.js";
import { buildMaestroContext } from "../src/maestro.js";
import { ownerState } from "../src/run.js";
import type { Tracker, TrackerIssue } from "../src/tracker.js";
import type { RunRecord } from "../src/types.js";

const run = (over: Partial<RunRecord>): RunRecord => ({ id: "r", agent: "dev", provider: "p", mode: "dispatch", task: "t", startedAt: "2026-12-30T10:00:00.000Z", durationMs: 1, exitCode: 0, output: "", ...over });
const issue = (key: string, type = "Epic"): TrackerIssue => ({ key, summary: key, status: "A fazer", type, category: "new" });
const jira = { baseUrl: "https://novo.atlassian.net", email: "a@b.c", apiToken: "token-novo" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("acompanhar um projeto", () => {
  const tracker = (search: (jql: string) => Promise<TrackerIssue[]>) => ({ search, listEpicChildren: async () => [issue("ABC-9", "Task")] }) as unknown as Tracker & { search: typeof search };

  it("mostra os épicos abertos com as filhas, sem exigir que sejam da pessoa", async () => {
    const asked: string[] = [];
    const epics = await fetchProject(tracker(async (jql) => (asked.push(jql), [issue("ABC-1")])), "ABC");
    expect(epics).toMatchObject([{ epic: { key: "ABC-1" }, childrenTotal: 1 }]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('project = "ABC"');
    expect(asked[0]).not.toContain("currentUser");
  });

  it("sem épico, ou num site sem o tipo Epic, mostra os cards; sem acesso, o erro aparece", async () => {
    const noType = tracker(async (jql) => (jql.includes("= Epic") ? Promise.reject(new Error("400")) : [issue("ABC-2", "Task")]));
    expect((await fetchProject(noType, "ABC")).map((e) => e.epic.key)).toEqual(["ABC-2"]);
    await expect(fetchProject(tracker(async () => Promise.reject(new Error("403"))), "ABC")).rejects.toThrow("403");
  });

  it("o histórico de outro projeto sai da tela; o que não cita card fica", async () => {
    vi.stubEnv("JIRA_BASE_URL", jira.baseUrl).stubEnv("JIRA_EMAIL", jira.email).stubEnv("JIRA_API_TOKEN", jira.apiToken).stubEnv("HARNESS_BOARD", "jira");
    const records = [run({ id: "velho", epic: "OLD-1" }), run({ id: "card", epic: "OLD-1", card: "OLD-2" }), run({ id: "novo", epic: "ABC-1" }), run({ id: "solto" })];
    const shown = async (project?: string) => recordsOf(await activeEpicSource({ jira: { ...jira, project }, board: { provider: "jira" } }), records).map((r) => r.id);
    expect(await shown("ABC")).toEqual(["novo", "solto"]);
    expect(await shown()).toHaveLength(4);
    const github = await activeEpicSource({ github: { owner: "eu", ownerType: "user", projectNumber: 1 } });
    expect(recordsOf(github, records).map((r) => r.id)).toEqual(["solto"]);
  });
});

describe("o que o Maestro lê", () => {
  it("diz qual quadro está conectado, e que vazio não é falha", () => {
    const context = buildMaestroContext({ epics: [], records: [], board: "Jira em https://novo.atlassian.net, projeto ABC" });
    expect(context).toContain("QUADRO CONECTADO: Jira em https://novo.atlassian.net, projeto ABC");
    expect(context).toContain("não é falha nem falta arquivo");
    expect(buildMaestroContext({ records: [] })).toContain("nenhum quadro conectado");
  });

  it("agente sem processo vivo não conta como trabalhando", () => {
    const records = [run({ status: "running", orphan: true }), run({ id: "b", status: "running", task: "de verdade" })];
    expect(buildMaestroContext({ records })).toContain("AGENTES TRABALHANDO AGORA: 1\n");
  });

  it("run antigo sem dono gravado é dado como morto depois de um dia", () => {
    const at = (hours: number) => ownerState(run({ status: "running", startedAt: new Date(Date.now() - hours * 3_600_000).toISOString() }));
    expect([at(1), at(50)]).toEqual(["unknown", "dead"]);
  });
});

it("conectar o Jira pergunta o projeto; trocar o token mantém o escolhido", async () => {
  vi.stubEnv("XDG_CONFIG_HOME", mkdtempSync(join(tmpdir(), "harness-cfg-")));
  vi.resetModules();
  const { boardConnection: board } = await import("../src/connections/board.js");
  const { loadConfig } = await import("../src/config.js");
  vi.stubGlobal("fetch", async (url: string) => new Response(JSON.stringify(String(url).includes("/project/search") ? { values: [{ key: "ABC", name: "Meu app" }, { key: "XYZ", name: "Outro" }] } : String(url).includes("/mypermissions") ? { permissions: Object.fromEntries(["BROWSE_PROJECTS", "CREATE_ISSUES", "TRANSITION_ISSUES", "ADD_COMMENTS"].map((key) => [key, { havePermission: true }])) } : { displayName: "Pessoa" })));
  const connect = async (...answers: string[]) => {
    const next = async () => answers.shift() ?? "";
    const terminal = { say: () => {}, ask: next, askSecret: next, confirm: async () => true, run: async () => 0 } satisfies Terminal;
    await board.configure!.run(terminal);
    return (await loadConfig()).jira?.project;
  };
  expect(await connect("1", jira.baseUrl, jira.email, jira.apiToken, "1")).toBe("ABC");
  expect(await connect("1", "", "", "", "")).toBe("ABC");
  expect(await connect("1", "", "", "", "XYZ")).toBe("XYZ");
  expect((await board.check()).detail).toContain("XYZ");
});
