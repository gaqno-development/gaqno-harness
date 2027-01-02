import { createBoardProvider } from "../boardprovider.js";
import { forgetConfig, loadConfig, rememberConfig, type HarnessConfig } from "../config.js";
import { validateGitHub } from "../github.js";
import { JiraRestTracker, jiraConfigFromEnv } from "../jira.js";
import { chooseFrom } from "./choose.js";
import type { Connection, Step, Terminal, Validation } from "./types.js";

const CHECK_TIMEOUT_MS = 8_000;

type JiraConfig = NonNullable<HarnessConfig["jira"]>;

/** Valida o Jira chamando /myself: devolve o nome da conta quando conecta. */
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

/** Pergunta mantendo o valor atual quando a pessoa só aperta Enter. */
async function askKeeping(terminal: Terminal, question: string, current = ""): Promise<string> {
  return (await terminal.ask(`${question}${current ? ` [${current}]` : ""}: `)) || current;
}

function requireValid({ ok, detail }: Validation): void {
  if (!ok) throw new Error(detail);
}

/** O projeto a acompanhar. Enter mantém o que estava: nenhum significa os épicos da pessoa no site todo. */
async function chooseProject(terminal: Terminal, { baseUrl, email, apiToken }: JiraConfig, current?: string): Promise<string | undefined> {
  const projects = await new JiraRestTracker({ baseUrl, email, token: apiToken }).listProjects();
  if (!projects.length) return undefined;
  terminal.say(`\nQual projeto acompanhar? ${current ? `Enter mantém ${current}.` : "Enter acompanha só os épicos em andamento atribuídos a você."}`);
  const picked = await chooseFrom(terminal, "Projeto", projects.map(({ key, name }) => `${key} · ${name}`));
  return picked?.split(" · ")[0] ?? (projects.some(({ key }) => key === current) ? current : undefined);
}

async function connectJira(terminal: Terminal, current?: JiraConfig): Promise<void> {
  const baseUrl = (await askKeeping(terminal, "Site (ex.: https://empresa.atlassian.net)", current?.baseUrl)).replace(/\/$/, "");
  const email = await askKeeping(terminal, "E-mail da conta Atlassian", current?.email);
  const apiToken = (await terminal.askSecret(`API token, criado em id.atlassian.com${current ? " (Enter mantém o atual)" : ""}: `)) || current?.apiToken;
  if (!baseUrl || !email || !apiToken) throw new Error("faltou site, e-mail ou token");
  const jira = { baseUrl, email, apiToken };
  requireValid(await validateJira(jira));
  // Outro site é outra empresa: as PRs da anterior não podem aparecer junto.
  if (current && current.baseUrl !== baseUrl && (await loadConfig()).org) {
    await forgetConfig(["org"]);
    terminal.say("O site mudou: escolha de novo a organização das PRs, na linha Pull requests.");
  }
  const project = await chooseProject(terminal, jira, current?.project);
  await rememberConfig({ jira: { ...jira, project }, board: { provider: "jira" } });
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

/** Remove o quadro em uso. Se o outro também estiver guardado, ele assume. */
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
    // O authStatus do Jira só diz se os campos estão preenchidos; aqui interessa se o acesso funciona.
    const { ok, detail } = jira ? await validateJira({ ...jira, apiToken: jira.token }) : await provider.authStatus();
    return { state: ok ? "ok" : "setup", detail: [provider.label, ok && jira && config.jira?.project, detail].filter(Boolean).join(" · "), linked: true };
  },
  nextStep: ({ state }) => (state === "ok" ? undefined : connectBoard),
};
