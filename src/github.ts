import { spawn } from "node:child_process";
import { estimateEta, type EpicProgress } from "./epics.js";
import type { TrackerIssue } from "./tracker.js";
import type { BoardInfo, BoardItem, BoardProvider, CanonicalStatus } from "./boardprovider.js";
import { STATUS_LABEL, statusFromName } from "./boardprovider.js";

/**
 * BoardProvider do GitHub Projects v2 (GraphQL). Token: o da config,
 * GH_TOKEN do ambiente ou `gh auth token` — nessa ordem. O board é o
 * projeto (owner + número) salvo na config pelo wizard.
 */
export interface GitHubConfig {
  token?: string;
  owner: string;
  ownerType: "org" | "user";
  projectNumber: number;
}

interface GhProject {
  id: string;
  title: string;
  statusField?: { id: string; options: { id: string; name: string }[] };
  items: BoardItem[];
  epics: EpicProgress[];
}

export class GitHubBoardProvider implements BoardProvider {
  id = "github";
  label = "GitHub Projects";
  private fetchFn: typeof fetch;
  private cached: GhProject | null = null;

  constructor(private cfg: GitHubConfig, fetchFn: typeof fetch = fetch) {
    this.fetchFn = fetchFn;
  }

  private async token(): Promise<string | null> {
    if (this.cfg.token) return this.cfg.token;
    if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
    return new Promise((resolve) => {
      const child = spawn("gh", ["auth", "token"], { stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("error", () => resolve(null));
      child.on("close", () => resolve(out.trim() || null));
    });
  }

  private async gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const token = await this.token();
    if (!token) throw new Error("sem token do GitHub: defina GH_TOKEN, rode `gh auth login` ou salve o token no wizard (connect)");
    const res = await this.fetchFn("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`GitHub GraphQL respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { data?: T; errors?: { message: string }[] };
    if (data.errors?.length) throw new Error(`GitHub GraphQL: ${data.errors[0].message}`);
    return data.data as T;
  }

  private ownerField() {
    return this.cfg.ownerType === "org" ? "organization" : "user";
  }

  async authStatus(): Promise<{ ok: boolean; detail: string }> {
    try {
      const data = await this.gql<{ viewer: { login: string } }>(`{ viewer { login } }`, {});
      return { ok: true, detail: `conectado como ${data.viewer.login} · projeto ${this.cfg.owner}/#${this.cfg.projectNumber}` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }

  async listBoards(): Promise<BoardInfo[]> {
    const data = await this.gql<Record<string, { projectsV2: { nodes: { id: string; number: number; title: string }[] } }>>(
      `query($login: String!) { ${this.ownerField()}(login: $login) { projectsV2(first: 20) { nodes { id number title } } } }`,
      { login: this.cfg.owner },
    );
    return data[this.ownerField()].projectsV2.nodes.map((p) => ({ id: String(p.number), title: p.title }));
  }

  private async loadProject(): Promise<GhProject> {
    if (this.cached) return this.cached;
    const data = await this.gql<Record<string, { projectV2: RawProject }>>(
      `query($login: String!, $number: Int!) {
        ${this.ownerField()}(login: $login) {
          projectV2(number: $number) {
            id
            title
            fields(first: 20) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
            items(first: 100) {
              nodes {
                id
                content { ... on Issue { title number url state createdAt updatedAt parent { number } subIssues(first: 50) { nodes { title number state createdAt updatedAt } } } ... on PullRequest { title number url state } }
                fieldValues(first: 10) { nodes { ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2SingleSelectField { id name } } } } }
              }
            }
          }
        }
      }`,
      { login: this.cfg.owner, number: this.cfg.projectNumber },
    );
    const raw = data[this.ownerField()].projectV2;
    const rawStatusField = raw.fields.nodes.find((f) => f.name === "Status" && f.options);
    const statusField = rawStatusField ? { id: rawStatusField.id, options: rawStatusField.options! } : undefined;
    const items: BoardItem[] = raw.items.nodes
      .filter((n) => n.content?.title && typeof n.content?.number === "number")
      .map((n) => {
        const statusValue = n.fieldValues.nodes.find((v) => v.field?.name === "Status")?.name;
        return {
          id: n.id,
          provider: this.id,
          key: `#${n.content!.number}`,
          title: n.content!.title,
          status: statusValue ? statusFromName(statusValue) : "todo",
          url: n.content!.url,
        } satisfies BoardItem;
      });
    const project: GhProject = { id: raw.id, title: raw.title, statusField, items, epics: epicsOf(raw.items.nodes, items) };
    this.cached = project;
    return project;
  }

  async listItems(): Promise<BoardItem[]> {
    return (await this.loadProject()).items;
  }

  /** Os itens abertos que não são sub-issue de outro, com as sub-issues como filhas. */
  async listEpics(): Promise<EpicProgress[]> {
    return (await this.loadProject()).epics;
  }

  async getItem(key: string): Promise<BoardItem | null> {
    const number = key.replace(/^#/, "");
    const items = await this.listItems();
    return items.find((i) => i.key === `#${number}`) ?? null;
  }

  async moveItem(itemId: string, status: CanonicalStatus): Promise<void> {
    const project = await this.loadProject();
    if (!project.statusField) throw new Error("o projeto não tem campo Status de seleção única");
    const option = project.statusField.options.find((o) => statusFromName(o.name) === status);
    if (!option) throw new Error(`o campo Status não tem opção equivalente a "${status}"`);
    await this.gql(
      `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
        updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) {
          projectV2Item { id }
        }
      }`,
      { project: project.id, item: itemId, field: project.statusField.id, option: option.id },
    );
    this.cached = null;
  }
}

interface RawIssue {
  title: string;
  number: number;
  state: string;
  createdAt?: string;
  updatedAt?: string;
}

interface RawProject {
  id: string;
  title: string;
  fields: { nodes: { id: string; name: string; options?: { id: string; name: string }[] }[] };
  items: {
    nodes: {
      id: string;
      content: (RawIssue & { url: string; parent?: { number: number } | null; subIssues?: { nodes: RawIssue[] } }) | null;
      fieldValues: { nodes: { name?: string; field?: { id: string; name: string } }[] };
    }[];
  };
}

const CATEGORY: Record<CanonicalStatus, string> = { backlog: "new", todo: "new", doing: "indeterminate", review: "indeterminate", done: "done" };

const toTrackerIssue = (raw: RawIssue, type: string, status?: CanonicalStatus): TrackerIssue => {
  const now = raw.state === "OPEN" ? (status ?? "todo") : "done";
  return { key: `#${raw.number}`, summary: raw.title, status: STATUS_LABEL[now], type, category: CATEGORY[now], created: raw.createdAt, updated: raw.updatedAt };
};

function epicsOf(nodes: RawProject["items"]["nodes"], items: BoardItem[]): EpicProgress[] {
  const statusOf = new Map(items.map((item) => [item.key, item.status]));
  return nodes.flatMap(({ content }) => {
    if (!content?.title || content.parent) return [];
    const epic = toTrackerIssue(content, "Issue", statusOf.get(`#${content.number}`));
    if (epic.category === "done") return [];
    const children = (content.subIssues?.nodes ?? []).map((raw) => toTrackerIssue(raw, "Sub-issue", statusOf.get(`#${raw.number}`)));
    const childrenDone = children.filter((c) => c.category === "done").length;
    return [{ epic, children, childrenTotal: children.length, childrenDone, open: children.filter((c) => c.category !== "done"), eta: estimateEta(epic.created, childrenDone, children.length) }];
  });
}

/** Validação do wizard: token + owner + projeto existem de verdade. */
export async function validateGitHub(
  cfg: GitHubConfig,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; detail: string }> {
  const provider = new GitHubBoardProvider(cfg, fetchFn);
  const auth = await provider.authStatus();
  if (!auth.ok) return auth;
  try {
    const boards = await provider.listBoards();
    const found = boards.find((b) => b.id === String(cfg.projectNumber));
    return found
      ? { ok: true, detail: `${auth.detail} · "${found.title}"` }
      : { ok: false, detail: `projeto #${cfg.projectNumber} não encontrado em ${cfg.owner} (vi: ${boards.map((b) => `#${b.id}`).join(", ") || "nenhum"})` };
  } catch (err) {
    return { ok: false, detail: (err as Error).message };
  }
}
