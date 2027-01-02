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

/** De onde a tela tira os épicos: o quadro que a pessoa escolheu, e só ele. */
export interface EpicSource {
  /** Muda quando muda o quadro ou a conta: leitura guardada de outra fonte não serve. */
  id: string;
  /** O que está sendo lido, para a tela e para o Maestro. */
  label: string;
  /** O card é deste quadro? O histórico da pasta pode ter trabalho de outro. */
  owns(key: string): boolean;
  read(boardsText: string): Promise<EpicsRead>;
  children(key: string): Promise<TrackerIssue[]>;
}

function jiraSource(project?: string): EpicSource | undefined {
  const config = jiraConfigFromEnv();
  if (!config) return undefined;
  const tracker = new JiraRestTracker(config);
  return {
    id: `jira ${config.baseUrl} ${config.email} ${project ?? ""}`.trim(),
    label: `Jira em ${config.baseUrl}, ${project ? `projeto ${project}` : "épicos em andamento atribuídos a você"}`,
    owns: (key) => !project || !JIRA_KEY.test(key) || boardOf(key) === project,
    /** Os quadros de boards.json; sem o arquivo, o projeto escolhido; sem projeto, os épicos em andamento da pessoa. */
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
    owns: (key) => !JIRA_KEY.test(key),
    read: async () => ({ epics: await provider().listEpics() }),
    children: async (key) => (await provider().listEpics()).find(({ epic }) => epic.key === key)?.children ?? [],
  };
}

export async function activeEpicSource(config?: HarnessConfig): Promise<EpicSource | undefined> {
  const cfg = config ?? (await loadConfig());
  return activeBoard(cfg) === "github" ? cfg.github && githubSource(cfg.github) : jiraSource(cfg.jira?.project);
}

/** O trabalho guardado na pasta que é do quadro em uso. O que não cita card vale para qualquer um. */
export function recordsOf(source: Pick<EpicSource, "owns"> | undefined, records: RunRecord[]): RunRecord[] {
  return source ? records.filter(({ epic, card }) => source.owns(card ?? epic ?? "")) : records;
}
