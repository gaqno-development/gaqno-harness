import { describe, expect, it } from "vitest";
import { estimateEta, fetchEpicsProgress, renderEpics } from "../src/epics.js";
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

describe("estimateEta (projeção pelo ritmo das filhas)", () => {
  const now = Date.parse("2026-12-30T12:00:00.000Z");
  it("sem criação, sem filhas ou sem nenhuma concluída: sem ETA (nada de chute)", () => {
    expect(estimateEta(undefined, 2, 10, now)).toBeUndefined();
    expect(estimateEta("2026-12-20T12:00:00.000Z", 0, 10, now)).toBeUndefined();
    expect(estimateEta("2026-12-20T12:00:00.000Z", 0, 0, now)).toBeUndefined();
    expect(estimateEta("2026-12-20T12:00:00.000Z", 10, 10, now)).toBeUndefined();
  });
  it("só 1 filha concluída não é ritmo: sem ETA (o print do Gabriel: 1/12 em 23 dias projetava set/2027)", () => {
    expect(estimateEta("2026-12-07T12:00:00.000Z", 1, 12, now)).toBeUndefined();
  });
  it("10 dias, 5 de 10 feitas → faltam ~10 dias", () => {
    const eta = estimateEta("2026-12-20T12:00:00.000Z", 5, 10, now);
    expect(eta).toBeDefined();
    const days = (Date.parse(eta!) - now) / 86_400_000;
    expect(days).toBeGreaterThan(9);
    expect(days).toBeLessThan(11);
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
