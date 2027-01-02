import { describe, expect, it, vi } from "vitest";
import { groupRunsByEpic, renderBoard } from "../src/board.js";
import { JiraRestTracker, adfBody, jiraConfigFromEnv } from "../src/jira.js";
import type { RunRecord } from "../src/types.js";

const record = (partial: Partial<RunRecord>): RunRecord => ({
  id: "x",
  agent: "dev",
  provider: "fake",
  mode: "dispatch",
  task: "tarefa",
  startedAt: "2026-12-30T00:00:00.000Z",
  durationMs: 1000,
  exitCode: 0,
  output: "",
  ...partial,
});

describe("board", () => {
  it("agrupa runs por épico e renderiza progresso", () => {
    const records = [
      record({ epic: "PRJ-1" }),
      record({ epic: "PRJ-1", agent: "gerente", exitCode: 1 }),
      record({}),
    ];
    const groups = groupRunsByEpic(records);
    expect(groups.get("PRJ-1")).toHaveLength(2);
    expect(groups.get("(sem épico)")).toHaveLength(1);
    const board = renderBoard(records, ["abc1234 feat: algo"]);
    expect(board).toContain("PRJ-1 — 2 runs (1 ok)");
    expect(board).toContain("abc1234 feat: algo");
  });
});

describe("jira REST", () => {
  it("config vem só do ambiente", () => {
    expect(jiraConfigFromEnv({})).toBeNull();
    expect(
      jiraConfigFromEnv({ JIRA_BASE_URL: "https://x.atlassian.net/", JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t" })?.baseUrl,
    ).toBe("https://x.atlassian.net");
  });

  it("adfBody monta um parágrafo por linha", () => {
    const body = adfBody("linha 1\nlinha 2");
    expect(body.body.content).toHaveLength(2);
    expect(body.body.content[0].content[0].text).toBe("linha 1");
  });

  it("getIssue chama a API v3 com Basic auth e mapeia a issue", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        key: "PRJ-1",
        fields: { summary: "Épico X", status: { name: "Em andamento", statusCategory: { key: "indeterminate" } }, issuetype: { name: "Epic" } },
      }),
      text: async () => "",
    })) as unknown as typeof fetch;
    const tracker = new JiraRestTracker({ baseUrl: "https://x.atlassian.net", email: "a@b.c", token: "segredo" }, fetchFn);
    const issue = await tracker.getIssue("PRJ-1");
    expect(issue).toEqual({ key: "PRJ-1", summary: "Épico X", status: "Em andamento", type: "Epic", category: "indeterminate" });
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://x.atlassian.net/rest/api/3/issue/PRJ-1");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("a@b.c:segredo").toString("base64")}`);
  });

  it("sem config, configured() explica o que falta e getIssue falha com a mesma mensagem", async () => {
    const tracker = new JiraRestTracker(null);
    expect(tracker.configured().ok).toBe(false);
    await expect(tracker.getIssue("PRJ-1")).rejects.toThrow(/JIRA_BASE_URL/);
  });
});
