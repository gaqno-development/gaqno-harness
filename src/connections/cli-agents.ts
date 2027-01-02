import { rememberConfig } from "../config.js";
import { spawnCapture, getProvider } from "../providers.js";
import { chooseFrom } from "./choose.js";
import { testProvider } from "./provider-test.js";
import type { Connection, Health, Step, Terminal } from "./types.js";

const CHECK_TIMEOUT_MS = 10_000;

interface CommandOutput {
  code: number;
  output: string;
}

/** O que muda de um agente de terminal para outro. */
export interface CliAgentSpec {
  id: string;
  label: string;
  install: string;
  login: string[];
  /** Dito antes de abrir o login, quando o programa não sai sozinho. */
  loginHint?: string;
  account: { command: string[]; read(result: CommandOutput): Health };
  configure?: Step;
}

const LOGGED_OUT: Health = { state: "login", detail: "instalado, falta entrar na conta" };

function readClaudeAccount({ output }: CommandOutput): Health {
  const account = JSON.parse(output) as { loggedIn?: boolean; subscriptionType?: string };
  if (!account.loggedIn) return LOGGED_OUT;
  return { state: "ok", detail: account.subscriptionType ? `plano ${account.subscriptionType}` : "conta conectada" };
}

const readCodexAccount = ({ code, output }: CommandOutput): Health =>
  code === 0 ? { state: "ok", detail: /chatgpt/i.test(output) ? "conta ChatGPT" : "conta conectada" } : LOGGED_OUT;

function readOpencodeAccounts({ code, output }: CommandOutput): Health {
  const accounts = output.split("\n").filter((line) => /\s{2,}\S/.test(line.trim()));
  if (code !== 0 || !accounts.length) return LOGGED_OUT;
  const names = [...new Set(accounts.map((line) => line.trim().split(/\s{2,}/)[0]))].join(", ");
  const model = process.env.HARNESS_OPENCODE_MODEL;
  return { state: "ok", detail: model ? `${names} · modelo ${model}` : names };
}

/** O Antigravity não tem comando que só diga se há conta: listar os modelos exige estar dentro. */
function readAntigravityAccount({ code, output }: CommandOutput): Health {
  if (code === 0) return { state: "ok", detail: "conta Google conectada" };
  return /auth|sign.?in|log.?in/i.test(output) ? LOGGED_OUT : { state: "unverified", detail: "instalado, conta não conferida" };
}

const chooseOpencodeModel: Step = {
  label: "escolher o modelo",
  command: "opencode models",
  async run(terminal) {
    const { stdout } = await spawnCapture("opencode", ["models"], process.cwd(), CHECK_TIMEOUT_MS);
    const model = await chooseFrom(terminal, "Modelo", stdout.split("\n").map((line) => line.trim()).filter(Boolean));
    if (model) await rememberConfig({ opencode: { model } });
  },
};

/** Na ordem em que um assume o trabalho do outro quando a cota acaba. */
export const CLI_AGENTS: CliAgentSpec[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    install: "npm i -g @anthropic-ai/claude-code",
    login: ["claude", "auth", "login"],
    account: { command: ["claude", "auth", "status"], read: readClaudeAccount },
  },
  {
    id: "codex",
    label: "Codex",
    install: "npm i -g @openai/codex",
    login: ["codex", "login"],
    account: { command: ["codex", "login", "status"], read: readCodexAccount },
  },
  {
    id: "opencode",
    label: "OpenCode",
    install: "npm i -g opencode-ai",
    login: ["opencode", "auth", "login"],
    // --standalone: sem ele, a primeira chamada sobe um serviço e pode não voltar.
    account: { command: ["opencode", "auth", "list", "--standalone"], read: readOpencodeAccounts },
    configure: chooseOpencodeModel,
  },
  {
    id: "antigravity",
    label: "Antigravity",
    install: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    login: ["agy"],
    loginHint: "Entre com a conta Google e depois saia do agy para voltar.",
    account: { command: ["agy", "models"], read: readAntigravityAccount },
  },
];

async function checkAccount({ command: [cmd, ...args], read }: CliAgentSpec["account"]): Promise<Health> {
  try {
    const { stdout, stderr, code } = await spawnCapture(cmd, args, process.cwd(), CHECK_TIMEOUT_MS);
    return read({ code, output: stdout.trim() || stderr });
  } catch {
    return { state: "unverified", detail: "instalado, conta não conferida" };
  }
}

function installStep(spec: CliAgentSpec): Step {
  return {
    label: "instalar",
    command: spec.install,
    async run(terminal) {
      if (!(await terminal.confirm(`Instalar o ${spec.label} com: ${spec.install}`))) return;
      // O pipe do instalador precisa de um shell; o resto roda igual nele.
      await terminal.run("bash", ["-c", spec.install]);
      if (!(await getProvider(spec.id).available()).ok) throw new Error(`a instalação não deixou o ${spec.label} no PATH. Rode à mão: ${spec.install}`);
      await loginStep(spec).run(terminal);
    },
  };
}

function loginStep(spec: CliAgentSpec): Step {
  const [command, ...args] = spec.login;
  return {
    label: "entrar na conta",
    command: spec.login.join(" "),
    async run(terminal: Terminal) {
      if (spec.loginHint) terminal.say(spec.loginHint);
      const code = await terminal.run(command, args);
      if (code !== 0) throw new Error(`o login do ${spec.label} não terminou (saída ${code})`);
    },
  };
}

export function cliAgentConnection(spec: CliAgentSpec): Connection {
  return {
    id: spec.id,
    label: spec.label,
    group: "agent",
    configure: spec.configure,
    async check() {
      const { ok } = await getProvider(spec.id).available();
      return ok ? checkAccount(spec.account) : { state: "install", detail: "não instalado" };
    },
    nextStep({ state }) {
      if (state === "install") return installStep(spec);
      return state === "ok" ? undefined : loginStep(spec);
    },
    test: () => testProvider(spec.id),
  };
}
