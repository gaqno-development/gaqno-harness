import { createBoardProvider } from "../boardprovider.js";
import { forgetConfig, loadConfig, rememberConfig, type HarnessConfig } from "../config.js";
import { validateGitHub } from "../github.js";
import { JiraRestTracker, jiraConfigFromEnv, maskSecrets } from "../jira.js";
import { chooseFrom } from "./choose.js";
import type { Connection, Step, Terminal, Validation } from "./types.js";

const CHECK_TIMEOUT_MS = 8_000;
const PROJECT_PERMISSIONS = ["BROWSE_PROJECTS", "CREATE_ISSUES", "TRANSITION_ISSUES", "ADD_COMMENTS"];

type JiraConfig = NonNullable<HarnessConfig["jira"]>;

export async function validateJira(cfg: JiraConfig, fetchFn: typeof fetch = fetch): Promise<Validation> {
  try {
    const auth = Buffer.from(`${cfg.email}:${cfg.apiToken}`).toString("base64");
    const res = await fetchFn(`${cfg.baseUrl.replace(/\/$/, "")}/rest/api/3/myself`, { headers: { Authorization: `Basic ${auth}`, Accept: "application/json" }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (!res.ok) return { ok: false, detail: `o Jira respondeu ${res.status} (confira site, e-mail e token)` };
    const { displayName } = (await res.json()) as { displayName?: string };
    return { ok: true, detail: displayName ? `conta de ${displayName}` : "conta conectada" };
  } catch (err) {
    return { ok: false, detail: `sem resposta do site (${(err as Error).message})` };
  }
}

export async function validateJiraProject(cfg: JiraConfig, project: string, fetchFn: typeof fetch = fetch): Promise<Validation> {
  const site = cfg.baseUrl.replace(/\/$/, "");
  const auth = Buffer.from(`${cfg.email}:${cfg.apiToken}`).toString("base64");
  const fail = (why: string): Validation => ({ ok: false, detail: maskSecrets(why, [cfg.apiToken, auth]) });
  try {
    const res = await fetchFn(`${site}/rest/api/3/project/${encodeURIComponent(project)}`, { headers: { Authorization: `Basic ${auth}`, Accept: "application/json" }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (res.status === 404) return fail(`projeto ${project} não existe ou não está visível em ${site}`);
    if (!res.ok) return fail(`o Jira em ${site} respondeu ${res.status} ao conferir o projeto ${project}: ${(await res.text()).slice(0, 300)}`);
  } catch (err) {
    return fail(`sem resposta de ${site} ao conferir o projeto ${project} (${(err as Error & { cause?: Error }).cause?.message ?? (err as Error).message})`);
  }
  try {
    const res = await fetchFn(`${site}/rest/api/3/mypermissions?projectKey=${encodeURIComponent(project)}&permissions=${PROJECT_PERMISSIONS.join(",")}`, { headers: { Authorization: `Basic ${auth}`, Accept: "application/json" }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (res.status !== 200) return fail(`o Jira em ${site} respondeu ${res.status} ao conferir as permissões no projeto ${project}: ${(await res.text()).slice(0, 300)}`);
    const { permissions = {} } = (await res.json()) as { permissions?: Record<string, { havePermission?: boolean }> };
    const missing = PROJECT_PERMISSIONS.filter((key) => permissions[key]?.havePermission !== true);
    if (missing.length) return fail(`a conta ${cfg.email} não tem ${missing.join(", ")} no projeto ${project} em ${site}`);
    return { ok: true, detail: `projeto ${project}` };
  } catch (err) {
    return fail(`sem resposta de ${site} ao conferir as permissões no projeto ${project} (${(err as Error & { cause?: Error }).cause?.message ?? (err as Error).message})`);
  }
}

async function askKeeping(terminal: Terminal, question: string, current = ""): Promise<string> {
  return (await terminal.ask(`${question}${current ? ` [${current}]` : ""}: `)) || current;
}

function requireValid({ ok, detail }: Validation): void {
  if (!ok) throw new Error(detail);
}

async function chooseProject(terminal: Terminal, { baseUrl, email, apiToken }: JiraConfig, current?: string, fetchFn: typeof fetch = fetch): Promise<string | undefined> {
  const projects = await new JiraRestTracker({ baseUrl, email, token: apiToken }, fetchFn).listProjects();
  if (!projects.length) return undefined;
  terminal.say(`\nQual projeto acompanhar? ${current ? `Enter mantém ${current}.` : "Enter acompanha só os épicos em andamento atribuídos a você."}`);
  const picked = await chooseFrom(terminal, "Projeto", projects.map(({ key, name }) => `${key} · ${name}`));
  return picked?.split(" · ")[0] ?? (projects.some(({ key }) => key === current) ? current : undefined);
}

export async function connectJira(terminal: Terminal, current?: JiraConfig, fetchFn: typeof fetch = fetch, configPath?: string): Promise<void> {
  const baseUrl = (await askKeeping(terminal, "Site (ex.: https://empresa.atlassian.net)", current?.baseUrl)).replace(/\/$/, "");
  const email = await askKeeping(terminal, "E-mail da conta Atlassian", current?.email);
  const apiToken = (await terminal.askSecret(`API token, criado em id.atlassian.com${current ? " (Enter mantém o atual)" : ""}: `)) || current?.apiToken;
  if (!baseUrl || !email || !apiToken) throw new Error("faltou site, e-mail ou token");
  const jira = { baseUrl, email, apiToken };
  requireValid(await validateJira(jira, fetchFn));
  const project = await chooseProject(terminal, jira, current?.project, fetchFn);
  if (project) requireValid(await validateJiraProject(jira, project, fetchFn));
  if (current && current.baseUrl !== baseUrl && (await loadConfig(configPath)).org) {
    await forgetConfig(["org"], configPath);
    terminal.say("O site mudou: escolha de novo a organização das PRs, na linha Pull requests.");
  }
  await rememberConfig({ jira: { ...jira, project }, board: { provider: "jira" } }, configPath);
}

async function connectGitHub(terminal: Terminal, current?: HarnessConfig["github"]): Promise<void> {
  const token = (await terminal.askSecret("Token do GitHub (Enter usa GH_TOKEN ou o gh logado): ")) || current?.token;
  const owner = await askKeeping(terminal, "Dono dos projetos (organização ou usuário)", current?.owner);
  const ownerType = (await askKeeping(terminal, "É org ou user?", current?.ownerType ?? "org")) === "user" ? "user" : "org";
  const projectNumber = Number(await askKeeping(terminal, "Número do projeto", current?.projectNumber?.toString()));
  if (!owner || !(projectNumber > 0)) throw new Error("faltou o dono ou o número do projeto");
  const github = { token, owner, ownerType, projectNumber } as const;
  requireValid(await validateGitHub(github));
  await rememberConfig({ github, board: { provider: "github" } });
}

const connectBoard: Step = {
  label: "escolher o quadro",
  async run(terminal) {
    const config = await loadConfig();
    terminal.say("  1. Jira\n  2. GitHub Projects");
    const choice = await terminal.ask("Quadro (número, Enter desiste): ");
    if (choice === "1") return connectJira(terminal, config.jira);
    if (choice === "2") return connectGitHub(terminal, config.github);
    if (choice) throw new Error(`"${choice}" não está na lista`);
  },
};

const removeBoard: Step = {
  label: "remover o quadro",
  async run(terminal) {
    const config = await loadConfig();
    const active = createBoardProvider(config);
    if (!active) return;
    if (!(await terminal.confirm(`Remover o ${active.label} e apagar o acesso guardado nesta máquina`))) return;
    await forgetConfig([active.id === "github" ? "github" : "jira", "board"]);
    if (active.id === "jira" && process.env.JIRA_API_TOKEN) throw new Error("o acesso guardado foi apagado, mas o seu shell ainda define JIRA_API_TOKEN: remova de lá também");
  },
};

export const boardConnection: Connection = {
  id: "board",
  label: "Quadro",
  group: "board",
  configure: { ...connectBoard, label: "trocar o quadro" },
  remove: removeBoard,
  async check() {
    const config = await loadConfig();
    const provider = createBoardProvider(config);
    if (!provider) return { state: "setup", detail: "nenhum quadro escolhido (Jira ou GitHub Projects)" };
    const jira = provider.id === "jira" && jiraConfigFromEnv();
    const { ok, detail } = jira ? await validateJira({ ...jira, apiToken: jira.token }) : await provider.authStatus();
    return { state: ok ? "ok" : "setup", detail: [provider.label, ok && jira && config.jira?.project, detail].filter(Boolean).join(" · "), linked: true };
  },
  nextStep: ({ state }) => (state === "ok" ? undefined : connectBoard),
};
