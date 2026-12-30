/**
 * Tracker: a interface entre o harness e o quadro de trabalho (hoje, Jira).
 * O harness só conhece esta interface; REST é o primeiro adaptador e o
 * Atlassian MCP entra depois atrás dela, sem mudar o resto (decisão do
 * Gabriel, 2026-12-30: REST primeiro).
 */
export interface TrackerIssue {
  key: string;
  summary: string;
  status: string;
  type: string;
  /** Categoria do status no Jira: "new" | "indeterminate" | "done". */
  category: string;
  /** Datas do issue (ISO) quando o adaptador as traz: início, última atualização e prazo. */
  created?: string;
  updated?: string;
  duedate?: string;
}

export interface Tracker {
  id: string;
  /** Checagem barata de configuração (variáveis presentes), sem chamar a rede. */
  configured(): { ok: boolean; detail: string };
  getIssue(key: string): Promise<TrackerIssue>;
  /** Filhas de um épico (issues ligadas pelo campo Epic Link / parent). */
  listEpicChildren(epicKey: string): Promise<TrackerIssue[]>;
  /** Épicos EM ANDAMENTO associados ao usuário da credencial (assignee = currentUser()). */
  listMyInProgressEpics(): Promise<TrackerIssue[]>;
  transition(issueKey: string, statusName: string): Promise<void>;
  comment(issueKey: string, text: string): Promise<void>;
}
