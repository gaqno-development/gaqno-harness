import { describe, expect, it } from "vitest";
import { fetchEpicsProgress, renderEpics } from "../src/epics.js";
import { JiraRestTracker } from "../src/jira.js";
import type { Tracker, TrackerIssue } from "../src/tracker.js";

const issue = (partial: Partial<TrackerIssue>): TrackerIssue => ({
  key: "MTPLK-1",
  summary: "Épico de exemplo",
  status: "Em andamento",
  type: "Epic",
  category: "indeterminate",
  ...partial,
});

describe("fetchEpicsProgress + renderEpics", () => {
  it("conta filhas done pelo statusCategory e renderiza a barra", async () => {
    const fake: Tracker = {
      id: "fake",
      configured: () => ({ ok: true, detail: "" }),
      getIssue: async () => issue({}),
      listMyInProgressEpics: async () => [issue({})],
      listEpicChildren: async () => [
        issue({ key: "MTPLK-2", category: "done" }),
        issue({ key: "MTPLK-3", category: "done" }),
        issue({ key: "MTPLK-4", category: "indeterminate" }),
        issue({ key: "MTPLK-5", category: "new" }),
      ],
      transition: async () => {},
      comment: async () => {},
    };
    const epics = await fetchEpicsProgress(fake);
    expect(epics).toHaveLength(1);
    expect(epics[0].childrenTotal).toBe(4);
    expect(epics[0].childrenDone).toBe(2);
    const out = renderEpics(epics);
    expect(out).toContain("MTPLK-1");
    expect(out).toContain("2/4 filhas");
  });

  it("lista vazia vira a mensagem honesta", () => {
    expect(renderEpics([])).toContain("Nenhum épico em andamento");
  });
});

describe("listMyInProgressEpics (JQL)", () => {
  it("consulta épicos em andamento do currentUser", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => ({ issues: [] }),
        text: async () => "",
      };
    }) as unknown as typeof fetch;
    const tracker = new JiraRestTracker({ baseUrl: "https://multiplik.atlassian.net", email: "a@b.c", token: "t" }, fetchFn);
    await tracker.listMyInProgressEpics();
    const jql = decodeURIComponent(calls[0]);
    expect(jql).toContain("issuetype = Epic");
    expect(jql).toContain('statusCategory = "In Progress"');
    expect(jql).toContain("assignee = currentUser()");
  });
});
