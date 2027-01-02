import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyConfigToEnv, loadConfig, reloadConfigEnv, saveConfig, type HarnessConfig } from "../src/config.js";
import { activeEpicSource } from "../src/epic-source.js";
import { jiraConfigFromEnv } from "../src/jira.js";

const jira = { baseUrl: "https://antigo.atlassian.net", email: "a@b.c", apiToken: "t-antigo" };
const github = { token: "gh-x", owner: "eu", ownerType: "user" as const, projectNumber: 3 };
const issue = (number: number, more: object = {}) => ({ title: `item ${number}`, number, url: "", state: "OPEN", parent: null, subIssues: { nodes: [] }, ...more });
const node = (content: object, status?: string) => ({ id: "i", content, fieldValues: { nodes: status ? [{ name: status, field: { id: "f", name: "Status" } }] : [] } });
const project = (...nodes: object[]) => ({ data: { user: { projectV2: { id: "p", title: "meu", fields: { nodes: [] }, items: { nodes } } } } });

/** Aplica uma configuração salva, como na abertura do harness. */
async function opened(cfg: HarnessConfig): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), "harness-src-")), "config.json");
  await saveConfig(cfg, path);
  await applyConfigToEnv(path);
  return path;
}

afterEach(async () => {
  await reloadConfigEnv("/nao/existe");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("o quadro que alimenta a tela", () => {
  it("com o GitHub escolhido, o Jira guardado ou do shell não é lido em lugar nenhum", async () => {
    vi.stubEnv("JIRA_BASE_URL", jira.baseUrl);
    vi.stubEnv("JIRA_EMAIL", jira.email);
    vi.stubEnv("JIRA_API_TOKEN", jira.apiToken);
    const path = await opened({ jira, github, board: { provider: "github" } });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => (asked.push(String(url)), new Response(JSON.stringify(project(node(issue(7)))))));
    const source = (await activeEpicSource(await loadConfig(path)))!;
    expect((await source.read("")).epics.map((e) => e.epic.key)).toEqual(["#7"]);
    expect(asked).toEqual(["https://api.github.com/graphql"]);
    expect(jiraConfigFromEnv()).toBeNull();
  });

  it("outra conta do Jira no shell não vence a escolhida, nem em parte", async () => {
    vi.stubEnv("JIRA_BASE_URL", jira.baseUrl);
    vi.stubEnv("JIRA_EMAIL", jira.email);
    await opened({ jira: { baseUrl: "https://novo.atlassian.net", email: "n@b.c", apiToken: "t-novo" }, board: { provider: "jira" } });
    expect(jiraConfigFromEnv()).toEqual({ baseUrl: "https://novo.atlassian.net", email: "n@b.c", token: "t-novo" });
  });

  it("trocar de quadro ou de conta muda a identidade, e o que estava guardado deixa de servir", async () => {
    const id = async (cfg: HarnessConfig) => (await activeEpicSource(await loadConfig(await opened(cfg))))?.id;
    const ids = [await id({ jira }), await id({ jira: { ...jira, email: "outro@b.c" } }), await id({ github }), await id({ github: { ...github, projectNumber: 4 } })];
    expect(new Set(ids).size).toBe(4);
  });

  it("sem nada conectado, não há fonte", async () => {
    for (const name of ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"]) vi.stubEnv(name, "");
    expect(await activeEpicSource({})).toBeUndefined();
  });
});

it("GitHub: cada item aberto é uma linha, com as sub-issues como filhas; fechado e sub-issue não viram linha", async () => {
  const subs = { nodes: [{ title: "a", number: 11, state: "CLOSED" }, { title: "b", number: 12, state: "OPEN" }] };
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(project(node(issue(10, { subIssues: subs }), "In Progress"), node(issue(12, { parent: { number: 10 } }), "In Review"), node(issue(13, { state: "CLOSED" })), node(issue(14), "Done")))));
  const source = (await activeEpicSource({ github }))!;
  const { epics } = await source.read("");
  expect(epics).toHaveLength(1);
  expect(epics[0]).toMatchObject({ epic: { key: "#10", status: "Em andamento" }, childrenTotal: 2, childrenDone: 1, open: [{ key: "#12", status: "Em revisão" }] });
  expect((await source.children("#10")).map((c) => c.key)).toEqual(["#11", "#12"]);
});
