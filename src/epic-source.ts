import { activeBoard, loadConfig, type HarnessConfig } from "./config.js";
import { parseBoards, type BoardStatus } from "./boards.js";
import { fetchBoards, fetchEpicsProgress, type EpicProgress } from "./epics.js";
import { GitHubBoardProvider } from "./github.js";
import { JiraRestTracker, jiraConfigFromEnv } from "./jira.js";
import type { TrackerIssue } from "./tracker.js";

export interface EpicsRead {
  epics: EpicProgress[];
  boards?: BoardStatus[];
}

/** De onde a tela tira os épicos: o quadro que a pessoa escolheu, e só ele. */
export interface EpicSource {
  /** Muda quando muda o quadro ou a conta: leitura guardada de outra fonte não serve. */
  id: string;
  read(boardsText: string): Promise<EpicsRead>;
  children(key: string): Promise<TrackerIssue[]>;
}

function jiraSource(): EpicSource | undefined {
  const config = jiraConfigFromEnv();
  if (!config) return undefined;
  const tracker = new JiraRestTracker(config);
  return {
    id: `jira ${config.baseUrl} ${config.email}`,
    /** Os quadros de boards.json; sem o arquivo, todos os épicos em andamento da pessoa. */
    async read(boardsText) {
      const boards = parseBoards(boardsText);
      return boards.length ? fetchBoards(tracker, boards) : { epics: await fetchEpicsProgress(tracker) };
    },
    children: (key) => tracker.listEpicChildren(key),
  };
}

function githubSource(github: NonNullable<HarnessConfig["github"]>): EpicSource {
  const provider = () => new GitHubBoardProvider(github);
  return {
    id: `github ${github.owner} ${github.projectNumber}`,
    read: async () => ({ epics: await provider().listEpics() }),
    children: async (key) => (await provider().listEpics()).find(({ epic }) => epic.key === key)?.children ?? [],
  };
}

export async function activeEpicSource(config?: HarnessConfig): Promise<EpicSource | undefined> {
  const cfg = config ?? (await loadConfig());
  return activeBoard(cfg) === "github" ? cfg.github && githubSource(cfg.github) : jiraSource();
}
