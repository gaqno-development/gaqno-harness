import { createBoardProvider } from "../boardprovider.js";
import { loadConfig, rememberConfig, type HarnessConfig } from "../config.js";
import { validateGitHub } from "../github.js";
import type { Connection, Step, Terminal, Validation } from "./types.js";

type JiraConfig = NonNullable<HarnessConfig["jira"]>;

/** Valida o Jira chamando /myself: devolve o nome da conta quando conecta. */
export async function validateJira(cfg: JiraConfig, fetchFn: typeof fetch = fetch): Promise<Validation> {
  try {
    const auth = Buffer.from(`${cfg.email}:${cfg.apiToken}`).toString("base64");
    const res = await fetchFn(`${cfg.baseUrl.replace(/\/$/, "")}/rest/api/3/myself`, { headers: { Authorization: `Basic ${auth}`, Accept: "application/json" } });
    if (!res.ok) return { ok: false, detail: `o Jira respondeu ${res.status} (confira site, e-mail e token)` };
    const me = (await res.json()) as { displayName?: string; emailAddress?: string };
    return { ok: true, detail: `conectado como ${me.displayName ?? "?"} (${me.emailAddress ?? cfg.email})` };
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

async function connectJira(terminal: Terminal, current?: JiraConfig): Promise<void> {
  const baseUrl = (await askKeeping(terminal, "Site (ex.: https://empresa.atlassian.net)", current?.baseUrl)).replace(/\/$/, "");
  const email = await askKeeping(terminal, "E-mail da conta Atlassian", current?.email);
  const apiToken = (await terminal.askSecret(`API token, criado em id.atlassian.com${current ? " (Enter mantém o atual)" : ""}: `)) || current?.apiToken;
  if (!baseUrl || !email || !apiToken) throw new Error("faltou site, e-mail ou token");
  const jira = { baseUrl, email, apiToken };
  requireValid(await validateJira(jira));
  await rememberConfig({ jira, board: { provider: "jira" } });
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

export const boardConnection: Connection = {
  id: "board",
  label: "Quadro",
  group: "board",
  configure: { ...connectBoard, label: "trocar o quadro" },
  async check() {
    const provider = createBoardProvider(await loadConfig());
    if (!provider) return { state: "setup", detail: "nenhum quadro escolhido (Jira ou GitHub Projects)" };
    const { ok, detail } = await provider.authStatus();
    return { state: ok ? "ok" : "setup", detail: `${provider.label} · ${detail}` };
  },
  nextStep: ({ state }) => (state === "ok" ? undefined : connectBoard),
};
