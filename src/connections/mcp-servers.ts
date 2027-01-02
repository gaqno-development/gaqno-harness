import { openInBrowser } from "../browser.js";
import { discoverMcp, OWN_SOURCE, probe, resolveServer, type McpServerDef, type McpStatus, type RawServer } from "../mcp.js";
import { login, logout } from "../mcp-oauth.js";
import { forgetKeys, removeServer, savedKeys, saveKeys, saveServer } from "../mcp-own.js";
import { isPublicName, maskSecrets } from "../secrets.js";
import type { Connection, Health, Step, Terminal } from "./types.js";

const CHECK_TIMEOUT_MS = 10_000;
const TRY_TIMEOUT_MS = 60_000;
const SERVER_NAME = /^[A-Za-z0-9][\w-]*$/;
const VARIABLE_NAME = /^[A-Za-z_]\w*$/;
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

const find = async (harnessDir: string, name: string): Promise<McpServerDef> => {
  const def = (await discoverMcp({ harnessDir })).find((server) => server.name === name);
  if (!def) throw new Error(`${name} não está mais declarado`);
  return def;
};

const describeTools = ({ tools, ms = 0 }: McpStatus): string => `respondeu com ${tools.length} ferramenta(s) em ${(ms / 1000).toFixed(1)}s`;

async function askKeys(terminal: Terminal, { fields, missing }: McpServerDef): Promise<Record<string, string>> {
  const answers: Record<string, string> = {};
  for (const field of fields) {
    const question = `${field} (${missing.includes(field) ? "Enter deixa para depois" : "Enter mantém"}): `;
    const answer = await (isPublicName(field) ? terminal.ask(question) : terminal.askSecret(question));
    if (answer) answers[field] = answer;
  }
  return answers;
}

const enterKeys = (harnessDir: string, name: string): Step => ({
  label: "informar as chaves",
  async run(terminal) {
    const def = await find(harnessDir, name);
    terminal.say("As chaves ficam só nesta máquina e não entram no ambiente dos agentes.");
    const answers = await askKeys(terminal, def);
    if (!Object.keys(answers).length) return;
    const keys = { ...(await savedKeys())[name], ...answers };
    const filled = def.withKeys(keys);
    if (!filled.missing.length) {
      terminal.say("Conectando…");
      const status = await probe(filled, TRY_TIMEOUT_MS);
      terminal.say(status.state === "ok" ? `✓ ${describeTools(status)}` : `✗ ${status.detail}`);
      if (status.state !== "ok" && !(await terminal.confirm("Guardar mesmo assim"))) return;
    }
    await saveKeys(name, keys);
  },
});

const signIn = (harnessDir: string, name: string): Step => ({
  label: "entrar na conta",
  command: "login no navegador",
  async run(terminal) {
    const { url } = await find(harnessDir, name);
    await login(url!, (page) => {
      openInBrowser(page);
      terminal.say(`Conclua o login no navegador. Se ele não abriu, use este endereço:\n${page}`);
    });
  },
});

const forget = ({ name, url }: McpServerDef, owned: boolean): Step => ({
  label: owned ? "remover o servidor" : "esquecer as chaves",
  async run(terminal) {
    if (!(await terminal.confirm(owned ? `Remover ${name} e apagar as chaves dele` : `Apagar as chaves de ${name} guardadas nesta máquina`))) return;
    await forgetKeys(name);
    if (!owned) return;
    await removeServer(name);
    if (url) await logout(url);
  },
});

async function healthOf(def: McpServerDef, linked: boolean): Promise<Health> {
  if (def.missing.length) return { state: "setup", detail: `falta ${def.missing.join(", ")}`, linked };
  if (!def.url) return { state: "unverified", detail: "t abre o servidor e testa", linked };
  const status = await probe(def, CHECK_TIMEOUT_MS);
  if (status.state === "ok") return { state: "ok", detail: `${status.tools.length} ferramenta(s)`, linked };
  return { state: status.state === "auth" ? "login" : "offline", detail: status.detail, linked };
}

function serverConnection(harnessDir: string, def: McpServerDef): Connection {
  const { name, fields } = def;
  const owned = def.source === OWN_SOURCE;
  const keys = fields.length ? enterKeys(harnessDir, name) : undefined;
  const steps: Partial<Record<Health["state"], Step>> = { setup: keys, login: keys ?? signIn(harnessDir, name), offline: keys };
  return {
    id: `mcp:${name}`,
    label: name,
    group: "tools",
    configure: keys && { ...keys, label: "trocar as chaves" },
    remove: forget(def, owned),
    async check() {
      return healthOf(await find(harnessDir, name), owned || Boolean((await savedKeys())[name]));
    },
    nextStep: ({ state }) => steps[state],
    async test() {
      const status = await probe(await find(harnessDir, name), TRY_TIMEOUT_MS);
      if (status.state !== "ok") throw new Error(status.detail);
      return describeTools(status);
    },
  };
}

export const mcpConnections = async (harnessDir: string): Promise<Connection[]> => (await discoverMcp({ harnessDir })).map((def) => serverConnection(harnessDir, def));

export const splitCommand = (line: string): string[] => [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(([, double, single, bare]) => double ?? single ?? bare);

function checkAddress(address: string): void {
  if (!URL.canParse(address)) throw new Error(`endereço inválido: ${address}`);
  const { protocol, hostname, username, password } = new URL(address);
  if (protocol !== "https:" && !LOCAL_HOSTS.includes(hostname)) throw new Error("fora desta máquina, o endereço precisa ser https");
  if (username || password) throw new Error("não coloque a senha no endereço");
}

async function askRemote(terminal: Terminal, name: string, url: string): Promise<RawServer> {
  checkAddress(url);
  const fixedKey = await terminal.confirm("Ele usa uma chave fixa (Bearer), em vez de login pelo navegador");
  const variable = `${name.replace(/\W/g, "_").toUpperCase()}_TOKEN`;
  return { type: "http", url, ...(fixedKey ? { headers: { Authorization: `Bearer \${${variable}}` } } : {}) };
}

async function askLocal(terminal: Terminal, line: string): Promise<RawServer> {
  const [command, ...args] = splitCommand(line);
  const names = (await terminal.ask("Variáveis que ele precisa, separadas por espaço (Enter se nenhuma): ")).split(/[\s,]+/).filter(Boolean);
  const invalid = names.find((name) => !VARIABLE_NAME.test(name));
  if (invalid) throw new Error("informe só o nome das variáveis; o valor é pedido em seguida, escondido");
  return { command, args, env: Object.fromEntries(names.map((name) => [name, `\${${name}}`])) };
}

export const addServer = (harnessDir: string): Step => ({
  label: "novo servidor MCP",
  async run(terminal) {
    const name = await terminal.ask("Nome, como os agentes vão chamar (Enter desiste): ");
    if (!name) return;
    if (!SERVER_NAME.test(name)) throw new Error("use só letras, números, hífen e sublinhado no nome");
    if ((await discoverMcp({ harnessDir })).some((server) => server.name === name)) throw new Error(`já existe um servidor ${name}`);
    const target = await terminal.ask("Endereço (https://…) ou comando que abre o servidor: ");
    if (!target) return;
    if (maskSecrets(target) !== target) throw new Error("há uma chave aí: escreva ${NOME_DA_CHAVE} no lugar dela, e o valor é pedido em seguida");
    const server = await (/^https?:/i.test(target) ? askRemote(terminal, name, target) : askLocal(terminal, target));
    await saveServer(name, server);
    if (resolveServer(name, server, OWN_SOURCE, {}).fields.length) await enterKeys(harnessDir, name).run(terminal);
  },
});
