import type { HarnessConfig } from "./config.js";
import { GitHubBoardProvider } from "./github.js";
import { JiraRestTracker, jiraConfigFromEnv } from "./jira.js";

/**
 * BoardProvider do blueprint v2: a abstração multi-board. O usuário
 * ESCOLHE o provedor (Jira, GitHub Projects, …) no wizard; o harness
 * trabalha com o modelo canônico de item, igual pra todos.
 */
export type CanonicalStatus = "backlog" | "todo" | "doing" | "review" | "done";

export interface BoardItem {
  id: string;
  provider: string;
  key: string;
  title: string;
  status: CanonicalStatus;
  assignee?: string;
  priority?: string;
  url?: string;
  updatedAt?: string;
}

export interface BoardInfo {
  id: string;
  title: string;
}

export interface BoardProvider {
  id: string;
  label: string;
  authStatus(): Promise<{ ok: boolean; detail: string }>;
  listBoards(): Promise<BoardInfo[]>;
  listItems(boardId: string): Promise<BoardItem[]>;
  getItem(key: string): Promise<BoardItem | null>;
  moveItem(itemId: string, status: CanonicalStatus): Promise<void>;
}

export function statusFromJiraCategory(category: string | undefined, statusName: string): CanonicalStatus {
  const name = statusName.toLowerCase();
  if (/review|revis/.test(name)) return "review";
  if (/backlog/.test(name)) return "backlog";
  if (category === "done") return "done";
  if (category === "indeterminate") return "doing";
  return "todo";
}

export function statusFromName(name: string): CanonicalStatus {
  const n = name.toLowerCase();
  if (/done|fechado|conclu|closed|complete/.test(n)) return "done";
  if (/review|revis|homolog/.test(n)) return "review";
  if (/progress|doing|andamento|execu/.test(n)) return "doing";
  if (/backlog/.test(n)) return "backlog";
  return "todo";
}

/** BoardProvider do Jira: adapta o Tracker REST existente pro modelo canônico. */
export class JiraBoardProvider implements BoardProvider {
  id = "jira";
  label = "Jira";
  constructor(private tracker: JiraRestTracker) {}

  async authStatus() {
    return this.tracker.configured();
  }
  async listBoards(): Promise<BoardInfo[]> {
    return this.tracker.configured().ok ? [{ id: "epics", title: "Épicos em andamento (meus)" }] : [];
  }
  async listItems(): Promise<BoardItem[]> {
    const epics = await this.tracker.listMyInProgressEpics();
    const items: BoardItem[] = [];
    for (const epic of epics) {
      items.push(this.toItem(epic.key, epic.summary, epic.status, epic.category));
      const children = await this.tracker.listEpicChildren(epic.key).catch(() => []);
      for (const child of children) items.push(this.toItem(child.key, child.summary, child.status, child.category));
    }
    return items;
  }
  async getItem(key: string): Promise<BoardItem | null> {
    try {
      const issue = await this.tracker.getIssue(key);
      return this.toItem(issue.key, issue.summary, issue.status, issue.category);
    } catch {
      return null;
    }
  }
  async moveItem(itemId: string, status: CanonicalStatus): Promise<void> {
    const target = { backlog: "Backlog", todo: "To Do", doing: "In Progress", review: "In Review", done: "Done" }[status];
    await this.tracker.transition(itemId, target);
  }
  private toItem(key: string, title: string, status: string, category?: string): BoardItem {
    return { id: key, provider: this.id, key, title, status: statusFromJiraCategory(category, status) };
  }
}

/** Escolha do wizard: número ou nome → id do provedor (vazio = manter o atual). */
export function parseBoardChoice(input: string, current?: string): string | null {
  const v = input.trim().toLowerCase();
  if (!v) return current ?? null;
  if (v === "1" || v.startsWith("jira")) return "jira";
  if (v === "2" || v.startsWith("git")) return "github";
  if (v === "3" || v.startsWith("linear")) return "linear";
  return null;
}

/** Cria o BoardProvider ativo a partir da config salva (+ ambiente, que vence). */
export function createBoardProvider(cfg: HarnessConfig): BoardProvider | null {
  const active = cfg.board?.provider ?? (cfg.jira ? "jira" : cfg.github ? "github" : null);
  if (active === "jira") {
    const jira = jiraConfigFromEnv();
    return jira ? new JiraBoardProvider(new JiraRestTracker(jira)) : null;
  }
  if (active === "github") {
    if (!cfg.github) return null;
    return new GitHubBoardProvider({ ...cfg.github, token: process.env.GH_TOKEN ?? cfg.github.token });
  }
  return null;
}

export const STATUS_LABEL: Record<CanonicalStatus, string> = {
  backlog: "Backlog",
  todo: "A fazer",
  doing: "Em andamento",
  review: "Em revisão",
  done: "Concluído",
};

/** Itens agrupados por status canônico, na ordem das colunas do blueprint. */
export function groupItemsByStatus(items: BoardItem[]): [CanonicalStatus, BoardItem[]][] {
  const order: CanonicalStatus[] = ["backlog", "todo", "doing", "review", "done"];
  return order.map((s) => [s, items.filter((i) => i.status === s)] as [CanonicalStatus, BoardItem[]]).filter(([, v]) => v.length);
}
