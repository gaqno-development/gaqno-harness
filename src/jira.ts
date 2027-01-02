import type { Tracker, TrackerIssue } from "./tracker.js";

/**
 * Adaptador Jira REST (API v3). Configuração só por ambiente, nada é
 * gravado em arquivo:
 *   JIRA_BASE_URL  ex.: https://suaempresa.atlassian.net
 *   JIRA_EMAIL     e-mail da conta Atlassian
 *   JIRA_API_TOKEN token gerado em id.atlassian.com (API tokens)
 *   HARNESS_BOARD  o quadro em uso; outro que não o Jira desliga este
 */
export interface JiraConfig {
  baseUrl: string;
  email: string;
  token: string;
}

export function jiraConfigFromEnv(env: NodeJS.ProcessEnv = process.env): JiraConfig | null {
  if (env.HARNESS_BOARD && env.HARNESS_BOARD !== "jira") return null; // a pessoa usa outro quadro
  const baseUrl = env.JIRA_BASE_URL?.replace(/\/$/, "");
  const email = env.JIRA_EMAIL;
  const token = env.JIRA_API_TOKEN;
  if (!baseUrl || !email || !token) return null;
  return { baseUrl, email, token };
}

/** Corpo de comentário no formato ADF mínimo (um parágrafo por linha do texto). */
export function adfBody(text: string) {
  return {
    body: {
      type: "doc",
      version: 1,
      content: text.split("\n").map((line) => ({
        type: "paragraph",
        content: line ? [{ type: "text", text: line }] : [],
      })),
    },
  };
}

interface RawIssue {
  key: string;
  fields: {
    summary: string;
    status: { name: string; statusCategory: { key: string } };
    issuetype: { name: string };
    created?: string;
    updated?: string;
    duedate?: string;
  };
}

/** O bastante para subir de um card até o épico. */
export interface ParentIssue {
  key: string;
  summary: string;
  epic: boolean;
  parent?: string;
}

const toIssue = (raw: RawIssue): TrackerIssue => ({
  key: raw.key,
  summary: raw.fields.summary,
  status: raw.fields.status.name,
  type: raw.fields.issuetype.name,
  category: raw.fields.status.statusCategory.key,
  created: raw.fields.created,
  updated: raw.fields.updated,
  duedate: raw.fields.duedate,
});

/**
 * Troca cada segredo por *** na mensagem. Também a forma codificada em URL, que o servidor pode ecoar:
 * ali o %XX casa em qualquer caixa (%2f%2B); o literal segue exato. As mais longas primeiro, para a menor não cortar a maior ao meio.
 */
export function maskSecrets(msg: string, secrets: string[]): string {
  const encoded = (s: string) =>
    new RegExp(encodeURIComponent(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%[0-9A-F]{2}/g, (m) => m.replace(/[A-F]/g, (c) => `[${c}${c.toLowerCase()}]`)), "g");
  return secrets.filter(Boolean).sort((a, b) => b.length - a.length).reduce((m, s) => m.replace(encoded(s), "***").replaceAll(s, "***"), msg);
}

export class JiraRestTracker implements Tracker {
  id = "jira-rest";
  private fetchFn: typeof fetch;

  constructor(private config: JiraConfig | null, fetchFn: typeof fetch = fetch) {
    this.fetchFn = fetchFn;
  }

  configured() {
    return this.config
      ? { ok: true, detail: `Jira em ${this.config.baseUrl} como ${this.config.email}` }
      : { ok: false, detail: "defina JIRA_BASE_URL, JIRA_EMAIL e JIRA_API_TOKEN no ambiente" };
  }

  private async call(path: string, init?: RequestInit): Promise<unknown> {
    if (!this.config) throw new Error(`Jira não configurado: ${this.configured().detail}.`);
    const { baseUrl, token } = this.config;
    const auth = Buffer.from(`${this.config.email}:${token}`).toString("base64");
    // O motivo vai para a tela e para o stderr: nunca com a credencial, mesmo que o servidor a devolva.
    const fail = (why: string) => new Error(maskSecrets(`Jira em ${baseUrl} ${why}`, [token, auth]));
    let res: Response;
    try {
      res = await this.fetchFn(`${baseUrl}${path}`, {
        ...init,
        headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json", Accept: "application/json", ...(init?.headers ?? {}) },
      });
    } catch (err) {
      throw fail(`não respondeu em ${path}: ${(err as Error & { cause?: Error }).cause?.message ?? (err as Error).message}`);
    }
    if (!res.ok) throw fail(`respondeu ${res.status} em ${path}: ${(await res.text()).slice(0, 300)}`);
    return res.status === 204 ? null : res.json();
  }

  async getIssue(key: string): Promise<TrackerIssue> {
    return toIssue((await this.call(`/rest/api/3/issue/${encodeURIComponent(key)}`)) as RawIssue);
  }

  async listEpicChildren(epicKey: string): Promise<TrackerIssue[]> {
    const jql = encodeURIComponent(`parent = ${epicKey} OR "Epic Link" = ${epicKey} ORDER BY created ASC`);
    const data = (await this.call(`/rest/api/3/search/jql?jql=${jql}&fields=summary,status,issuetype,created,updated,duedate&maxResults=100`)) as { issues: RawIssue[] };
    return data.issues.map(toIssue);
  }

  async listMyInProgressEpics(): Promise<TrackerIssue[]> {
    const jql = encodeURIComponent(
      `issuetype = Epic AND statusCategory = "In Progress" AND assignee = currentUser() ORDER BY updated DESC`,
    );
    const data = (await this.call(`/rest/api/3/search/jql?jql=${jql}&fields=summary,status,issuetype,created,updated,duedate&maxResults=50`)) as {
      issues: RawIssue[];
    };
    return data.issues.map(toIssue);
  }

  /** Os projetos que a conta enxerga, do mexido há menos tempo ao mais antigo. */
  async listProjects(): Promise<{ key: string; name: string }[]> {
    const data = (await this.call("/rest/api/3/project/search?orderBy=-lastIssueUpdatedTime&maxResults=100")) as { values: { key: string; name: string }[] };
    return data.values.map(({ key, name }) => ({ key, name }));
  }

  /** Busca genérica por JQL — a base do BoardProvider do Jira. */
  async search(jql: string, maxResults = 50): Promise<TrackerIssue[]> {
    const data = (await this.call(
      `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=summary,status,issuetype,created,updated,duedate&maxResults=${maxResults}`,
    )) as { issues: RawIssue[] };
    return data.issues.map(toIssue);
  }

  /** Pai e nível de cada issue, em qualquer status. */
  async parents(keys: string[]): Promise<ParentIssue[]> {
    const jql = encodeURIComponent(`key in (${keys.join(", ")})`);
    const data = (await this.call(`/rest/api/3/search/jql?jql=${jql}&fields=summary,issuetype,parent&maxResults=100`)) as {
      issues: { key: string; fields: { summary: string; issuetype: { hierarchyLevel?: number }; parent?: { key: string } } }[];
    };
    return data.issues.map(({ key, fields }) => ({ key, summary: fields.summary, epic: fields.issuetype.hierarchyLevel === 1, parent: fields.parent?.key }));
  }

  async transition(issueKey: string, statusName: string): Promise<void> {
    const data = (await this.call(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`)) as {
      transitions: { id: string; to: { name: string } }[];
    };
    const target = data.transitions.find((t) => t.to.name.toLowerCase() === statusName.toLowerCase());
    if (!target) {
      throw new Error(`Sem transição pra "${statusName}" em ${issueKey}. Disponíveis: ${data.transitions.map((t) => t.to.name).join(", ")}.`);
    }
    await this.call(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`, {
      method: "POST",
      body: JSON.stringify({ transition: { id: target.id } }),
    });
  }

  async comment(issueKey: string, text: string): Promise<void> {
    await this.call(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
      method: "POST",
      body: JSON.stringify(adfBody(text)),
    });
  }
}
