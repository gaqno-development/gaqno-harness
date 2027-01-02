import { JiraRestTracker, jiraConfigFromEnv } from "./jira.js";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createBoardProvider, parseBoardChoice } from "./boardprovider.js";
import { CONFIG_PATH, loadConfig, saveConfig, type HarnessConfig } from "./config.js";
import { validateGitHub } from "./github.js";
import { PROVIDERS } from "./providers.js";
import { bold, muted, statusDot } from "./theme.js";

/** Valida a chave do OpenRouter na API de verdade (GET /auth/key). */
export async function validateOpenRouterKey(key: string, fetchFn: typeof fetch = fetch): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetchFn("https://openrouter.ai/api/v1/auth/key", { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) return { ok: false, detail: `a API respondeu ${res.status} (chave recusada)` };
    const data = (await res.json()) as { data?: { label?: string; usage?: number; limit?: number | null } };
    const limit = data.data?.limit == null ? "sem teto" : `teto US$ ${data.data.limit}`;
    return { ok: true, detail: `válida · uso US$ ${data.data?.usage ?? 0} · ${limit}` };
  } catch (err) {
    return { ok: false, detail: `sem resposta da API (${(err as Error).message})` };
  }
}

/** Valida o Jira chamando /myself: devolve o nome da conta quando conecta. */
export async function validateJira(
  cfg: { baseUrl: string; email: string; apiToken: string },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; detail: string }> {
  try {
    const auth = Buffer.from(`${cfg.email}:${cfg.apiToken}`).toString("base64");
    const res = await fetchFn(`${cfg.baseUrl.replace(/\/$/, "")}/rest/api/3/myself`, {
      headers: { Authorization: `Basic ${auth}`, Accept: "application/json" },
    });
    if (!res.ok) return { ok: false, detail: `o Jira respondeu ${res.status} (confira site, e-mail e token)` };
    const me = (await res.json()) as { displayName?: string; emailAddress?: string };
    return { ok: true, detail: `conectado como ${me.displayName ?? "?"} (${me.emailAddress ?? cfg.email})` };
  } catch (err) {
    return { ok: false, detail: `sem resposta do site (${(err as Error).message})` };
  }
}

function ask(rl: ReturnType<typeof createInterface>, question: string): Promise<string> {
  return new Promise((resolve) => rl.question(question, (answer) => resolve(answer.trim())));
}

/** Pergunta com eco mascarado (segredo não aparece na tela). */
function askSecret(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    if (!stdin.isTTY) {
      // Sem TTY não há como mascarar: lê a linha crua e segue.
      let buf = "";
      stdin.once("data", (d) => resolve(String(d).split("\n")[0].trim() || buf));
      return;
    }
    stdin.setRawMode(true);
    stdin.resume();
    let value = "";
    const onData = (chunk: Buffer) => {
      for (const ch of String(chunk)) {
        if (ch === "\n" || ch === "\r") {
          stdin.setRawMode(false);
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003") process.exit(130);
        if (ch === "\u007f") {
          value = value.slice(0, -1);
          process.stdout.write("\b \b");
        } else {
          value += ch;
          process.stdout.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

/** Detecta o Ollama e lista os modelos instalados. */
export async function validateOllama(
  host: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; detail: string; models: string[] }> {
  try {
    const res = await fetchFn(`${host.replace(/\/$/, "")}/api/tags`, { signal: AbortSignal.timeout(3_000) });
    if (!res.ok) return { ok: false, detail: `o Ollama respondeu ${res.status} em ${host}`, models: [] };
    const data = (await res.json()) as { models?: { name: string }[] };
    const models = (data.models ?? []).map((m) => m.name);
    return {
      ok: true,
      detail: models.length ? `${models.length} modelo(s) instalado(s)` : "servidor no ar, nenhum modelo instalado (rode: ollama pull llama3.1)",
      models,
    };
  } catch {
    return { ok: false, detail: `Ollama fora do ar em ${host} — instale em ollama.com e rode: ollama serve`, models: [] };
  }
}

const CLI_GUIDANCE: Record<string, { install: string; login: string }> = {
  "claude-code": { install: "npm i -g @anthropic-ai/claude-code", login: "o login é o do próprio Claude Code: rode `claude` uma vez e entre na sua conta" },
  codex: { install: "npm i -g @openai/codex", login: "o login é o do próprio Codex: rode `codex login` uma vez" },
  opencode: { install: "npm i -g opencode-ai", login: "entre com `opencode auth login` e, se quiser fixar o modelo, defina HARNESS_OPENCODE_MODEL (provedor/modelo)" },
  antigravity: { install: "curl -fsSL https://antigravity.google/cli/install.sh | bash", login: "rode `agy` uma vez e entre com a conta Google" },
};
/** Os agentes de terminal que o harness conduz, na ordem da tela. */
const CLI_LABELS: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity" };

export interface ConnectionItem {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  /** O que falta: install (CLI ausente), key (chave), server (serviço fora), model (sem modelo), config (não configurado). */
  missing?: "install" | "key" | "server" | "model" | "config";
}

/**
 * As pendências: o estado das 5 integrações, checado de verdade
 * (CLI no PATH, chave validada na API, servidor respondendo, Jira
 * com /myself). É a primeira tela de quem roda o harness sem comando.
 */
export async function connectionStatus(existing?: HarnessConfig): Promise<ConnectionItem[]> {
  const cfg = existing ?? (await loadConfig());
  const cli = async (id: string, label: string): Promise<ConnectionItem> => {
    const a = await PROVIDERS[id].available();
    return { id, label, ok: a.ok, detail: a.detail, missing: a.ok ? undefined : "install" };
  };
  const openrouter = async (): Promise<ConnectionItem> => {
    const key = process.env.OPENROUTER_API_KEY ?? cfg.openrouterApiKey;
    if (!key) return { id: "openrouter", label: "OpenRouter", ok: false, detail: "sem chave de API", missing: "key" };
    const v = await validateOpenRouterKey(key);
    return { id: "openrouter", label: "OpenRouter", ok: v.ok, detail: v.detail, missing: v.ok ? undefined : "key" };
  };
  const ollama = async (): Promise<ConnectionItem> => {
    const v = await validateOllama(process.env.OLLAMA_HOST ?? cfg.ollama?.host ?? "http://localhost:11434");
    return {
      id: "ollama",
      label: "Ollama",
      ok: v.ok && v.models.length > 0,
      detail: v.ok ? `${v.detail}${cfg.ollama?.model ? ` · padrão: ${cfg.ollama.model}` : ""}` : v.detail,
      missing: !v.ok ? "server" : v.models.length === 0 ? "model" : undefined,
    };
  };
  // O BRAIN (ai-memory) é opcional por desenho: aparece no status, mas
  // nunca vira pendência — sem ele o harness usa a memória local.
  const brain = async (): Promise<ConnectionItem> => {
    const up = await import("./aimemory.js").then(({ AiMemoryClient }) => new AiMemoryClient().available()).catch(() => false);
    return { id: "ai-memory", label: "BRAIN", ok: up, detail: up ? "ai-memory acessível" : "ai-memory não detectado (opcional)" };
  };
  // O board é uma escolha: Jira, GitHub Projects, etc. O item mostra o
  // provedor ATIVO e o estado real da autenticação dele.
  const board = async (): Promise<ConnectionItem> => {
    const provider = createBoardProvider(cfg);
    if (!provider) return { id: "board", label: "Board", ok: false, detail: "nenhum board escolhido (Jira, GitHub Projects, …)", missing: "config" };
    const v = await provider.authStatus();
    return { id: "board", label: `Board (${provider.label})`, ok: v.ok, detail: v.detail, missing: v.ok ? undefined : "config" };
  };
  // Nenhuma depende da outra: juntas, a espera é a da mais lenta, e não a soma.
  return Promise.all([...Object.entries(CLI_LABELS).map(([id, label]) => cli(id, label)), openrouter(), ollama(), brain(), board()]);
}

/**
 * O essencial está configurado nesta máquina? Só olha o que é local (CLI
 * instalado e Jira preenchido), para a tela abrir sem esperar a rede. Jira que
 * recusa o acesso aparece na própria aba de épicos.
 */
export async function readyLocally(): Promise<boolean> {
  if (!new JiraRestTracker(jiraConfigFromEnv()).configured().ok) return false;
  return (await Promise.all(Object.keys(CLI_LABELS).map((id) => PROVIDERS[id].available()))).some((a) => a.ok);
}

const AI_ITEM_IDS = [...Object.keys(CLI_LABELS), "openrouter", "ollama"];

/**
 * O essencial pra trabalhar: pelo menos UMA IA conectada + o board
 * ativo respondendo. O resto é opcional e não segura a entrada no
 * dashboard — vira aviso de uma linha.
 */
export function essentialsOk(items: ConnectionItem[]): boolean {
  const aiOk = items.some((i) => AI_ITEM_IDS.includes(i.id) && i.ok);
  const boardOk = items.some((i) => i.id === "board" && i.ok);
  return aiOk && boardOk;
}

export function renderStatus(items: ConnectionItem[]): string {
  const lines = items.map(
    (i) => `  ${statusDot(i.ok ? "ok" : "fail")} ${bold(i.label.padEnd(12))} ${i.ok ? "conectado" : "pendente"} ${muted(`· ${i.detail}`)}`,
  );
  const pending = items.filter((i) => !i.ok).length;
  lines.push(``, pending ? `  ${pending} pendência(s) — vou te guiar por elas.` : `  Tudo conectado. Nenhuma pendência.`);
  return lines.join("\n");
}

/** Roda um comando de instalação/pull herdando o terminal (o usuário vê o progresso) e devolve o exit code. */
function runShellCommand(cmd: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: "inherit", shell: process.platform === "win32" });
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

/**
 * O wizard de conexão — e a primeira tela de quem roda o harness sem
 * comando: mostra as PENDÊNCIAS e resolve as faltantes pelo próprio
 * harness (instala CLI via npm, baixa modelo do Ollama, valida chave
 * e Jira com chamada real). O que já está conectado é pulado.
 * A checagem roda sob a tela de loading; a parte interativa, fora dela.
 */
export async function runConnectWizard(): Promise<void> {
  const existing = await loadConfig();
  const { withSplash } = await import("./ascii.js");
  const items = await withSplash("verificando conexões…", () => connectionStatus(existing));
  console.log("🔌 gaqno-harness · conexões\n");
  console.log(renderStatus(items));

  const pending = items.filter((i) => !i.ok);
  if (!pending.length) {
    console.log(`\nPróximos passos: gaqno-harness board · gaqno-harness epics · gaqno-harness dispatch <agente> "<tarefa>"`);
    return;
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const yes = async (question: string) => /^s(im)?$/i.test(await ask(rl, question));

  for (const item of pending) {
    console.log(`\n${item.label}:`);
    if (item.missing === "install") {
      const guide = CLI_GUIDANCE[item.id];
      if (await yes(`  Instalo por você agora? (${guide.install}) [s/N]: `)) {
        const [cmd, ...args] = guide.install.includes("|") ? ["bash", "-c", guide.install] : guide.install.split(" ");
        const code = await runShellCommand(cmd, args);
        const after = await PROVIDERS[item.id].available();
        console.log(code === 0 && after.ok ? `  ✓ instalado. ${guide.login}` : `  ✗ a instalação não resolveu (${after.detail}). Tente manual: ${guide.install}`);
      } else {
        console.log(`  quando quiser: ${guide.install} · depois, ${guide.login}`);
      }
    } else if (item.id === "openrouter") {
      const orKey = await askSecret("  Chave de API (Enter pula): ");
      if (orKey) {
        const v = await validateOpenRouterKey(orKey);
        console.log(`  ${v.ok ? "✓" : "✗"} ${v.detail}`);
        if (v.ok) await saveConfig({ openrouterApiKey: orKey });
      }
    } else if (item.id === "ollama" && item.missing === "server") {
      console.log("  O Ollama é um serviço do sistema: instale em ollama.com, rode `ollama serve` e reabra o harness.");
    } else if (item.id === "ollama" && item.missing === "model") {
      if (await yes("  Baixo o llama3.1 por você agora? (ollama pull) [s/N]: ")) {
        await runShellCommand("ollama", ["pull", "llama3.1"]);
      }
      const host = process.env.OLLAMA_HOST ?? existing.ollama?.host ?? "http://localhost:11434";
      const after = await validateOllama(host);
      if (after.models.length) {
        after.models.forEach((m, i) => console.log(`    ${i + 1}. ${m}`));
        const pick = await ask(rl, `  Modelo padrão (número, Enter = ${after.models[0]}): `);
        const chosen = after.models[Number(pick) - 1] ?? after.models[0];
        await saveConfig({ ollama: { host, model: chosen } });
        console.log(`  ✓ modelo padrão: ${chosen}`);
      }
    } else if (item.id === "board") {
      console.log("  Qual board você usa?");
      console.log("    1) Jira");
      console.log("    2) GitHub Projects");
      console.log("    3) Linear (em breve)");
      const choice = parseBoardChoice(await ask(rl, "  Escolha (número ou nome, Enter mantém o atual): "), existing.board?.provider);
      if (choice === "jira") {
        const baseUrl = (await ask(rl, "  Site (ex.: https://empresa.atlassian.net): ")) || existing.jira?.baseUrl || "";
        if (baseUrl) {
          const email = (await ask(rl, "  E-mail da conta Atlassian: ")) || existing.jira?.email || "";
          const apiToken = (await askSecret("  API token (id.atlassian.com > API tokens): ")) || existing.jira?.apiToken || "";
          if (email && apiToken) {
            const v = await validateJira({ baseUrl, email, apiToken });
            console.log(`  ${v.ok ? "✓" : "✗"} ${v.detail}`);
            if (v.ok) await saveConfig({ jira: { baseUrl: baseUrl.replace(/\/$/, ""), email, apiToken }, board: { provider: "jira" } });
          } else {
            console.log("  etapa pulada (faltou e-mail ou token)");
          }
        }
      } else if (choice === "github") {
        const token = (await askSecret("  Token do GitHub (Enter = usar GH_TOKEN ou o `gh` logado): ")) || existing.github?.token;
        const owner = (await ask(rl, "  Dono dos projetos (org ou usuário, ex.: gaqno-development): ")) || existing.github?.owner || "";
        const typeAnswer = (await ask(rl, "  É org ou user? (Enter = org): ")) || existing.github?.ownerType || "org";
        const numberAnswer = await ask(rl, "  Número do projeto (ex.: 6): ");
        const projectNumber = Number(numberAnswer || existing.github?.projectNumber || 0);
        if (owner && projectNumber > 0) {
          const ghCfg = { token, owner, ownerType: typeAnswer === "user" ? ("user" as const) : ("org" as const), projectNumber };
          const v = await validateGitHub(ghCfg);
          console.log(`  ${v.ok ? "✓" : "✗"} ${v.detail}`);
          if (v.ok) await saveConfig({ github: ghCfg, board: { provider: "github" } });
        } else {
          console.log("  etapa pulada (faltou dono ou número do projeto)");
        }
      } else if (choice === "linear") {
        console.log("  Linear entra na próxima rodada do BoardProvider — por hoje, Jira e GitHub Projects estão prontos.");
      } else {
        console.log("  etapa pulada (nenhum board escolhido)");
      }
    }
  }
  rl.close();

  const finalItems = await connectionStatus();
  console.log(`\nEstado final:\n${renderStatus(finalItems)}`);
  console.log(`\nConfiguração em ${CONFIG_PATH} (permissão 0600). Ambiente sempre vence o arquivo.`);
}
