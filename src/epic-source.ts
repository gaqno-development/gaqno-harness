import { activeBoard, loadConfig, type HarnessConfig } from "./config.js";
import { boardOf, parseBoards, type BoardStatus } from "./boards.js";
import { JIRA_KEY } from "./commit.js";
import { fetchBoards, fetchEpicsProgress, fetchProject, type EpicProgress } from "./epics.js";
import { GitHubBoardProvider } from "./github.js";
import { JiraRestTracker, jiraConfigFromEnv } from "./jira.js";
import type { TrackerIssue } from "./tracker.js";
import type { RunRecord } from "./types.js";

export interface EpicsRead {
  epics: EpicProgress[];
  boards?: BoardStatus[];
}

export interface EpicSource {
  id: string;
  label: string;
  place: string;
  owns(key: string): boolean;
  read(boardsText: string): Promise<EpicsRead>;
  children(key: string): Promise<TrackerIssue[]>;
}

const siteName = (url: string): string => url.replace(/^https?:\/\//, "").replace(/(\.atlassian\.net)?\/?$/, "");

function jiraSource(project?: string): EpicSource | undefined {
  const config = jiraConfigFromEnv();
  if (!config) return undefined;
  const tracker = new JiraRestTracker(config);
  return {
    id: `jira ${config.baseUrl} ${config.email} ${project ?? ""}`.trim(),
    label: `Jira em ${config.baseUrl}, ${project ? `projeto ${project}` : "épicos em andamento atribuídos a você"}`,
    place: ["Jira", siteName(config.baseUrl), project].filter(Boolean).join(" "),
    owns: (key) => !project || !JIRA_KEY.test(key) || boardOf(key) === project,
    async read(boardsText) {
      const boards = parseBoards(boardsText);
      if (boards.length) return fetchBoards(tracker, boards);
      return { epics: await (project ? fetchProject(tracker, project) : fetchEpicsProgress(tracker)) };
    },
    children: (key) => tracker.listEpicChildren(key),
  };
}

function githubSource(github: NonNullable<HarnessConfig["github"]>): EpicSource {
  const provider = () => new GitHubBoardProvider(github);
  return {
    id: `github ${github.owner} ${github.projectNumber}`,
    label: `GitHub Projects, projeto ${github.owner}/#${github.projectNumber}`,
    place: `GitHub Projects ${github.owner}`,
    owns: (key) => !JIRA_KEY.test(key),
    read: async () => ({ epics: await provider().listEpics() }),
    children: async (key) => (await provider().listEpics()).find(({ epic }) => epic.key === key)?.children ?? [],
  };
}

export async function activeEpicSource(config?: HarnessConfig): Promise<EpicSource | undefined> {
  const cfg = config ?? (await loadConfig());
  return activeBoard(cfg) === "github" ? cfg.github && githubSource(cfg.github) : jiraSource(cfg.jira?.project);
}

export function recordsOf(source: Pick<EpicSource, "owns"> | undefined, records: RunRecord[]): RunRecord[] {
  return source ? records.filter(({ epic, card }) => source.owns(card ?? epic ?? "")) : records;
}
