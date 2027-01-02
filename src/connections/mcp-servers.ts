import { openInBrowser } from "../browser.js";
import { discoverMcp, OWN_SOURCE, probe, resolveServer, type McpServerDef, type McpStatus, type RawServer } from "../mcp.js";
import { CATALOG_SOURCE, isFromCatalog, isLinked, MCP_CATALOG } from "../mcp-catalog.js";
import { hasLogin, logout, signIn } from "../mcp-oauth.js";
import { forgetKeys, removeServer, savedKeys, saveKeys, saveServer } from "../mcp-own.js";
import { onPath } from "../path.js";
import { isPublicName, maskSecrets } from "../secrets.js";
import { install, uvInstaller } from "./install.js";
import { askUsers, usersOf, type ServerUsers } from "./server-users.js";
import { grantServer } from "../agent-tools.js";
import { isUsable, type Connection, type Health, type Step, type Terminal } from "./types.js";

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

const choosesUsers = (harnessDir: string, name: string, label = "escolher quem usa"): Step => ({
  label,
  async run(terminal) {
    terminal.say("Conectando…");
    const status = await probe(await find(harnessDir, name), TRY_TIMEOUT_MS);
    if (status.state !== "ok") throw new Error(status.detail);
    terminal.say(`✓ ${describeTools(status)}`);
    await askUsers(terminal, harnessDir, name, status);
  },
});

const thenChooseUsers = (step: Step, harnessDir: string, name: string): Step => ({
  ...step,
  async run(terminal) {
    await step.run(terminal);
    const def = await find(harnessDir, name);
    const ready = !def.missing.length && (!def.url || (await hasLogin(def.url)) || def.fields.length > 0);
    const { using, available } = await usersOf(harnessDir, name);
    if (!ready || using.length || !available.length) return;
    await choosesUsers(harnessDir, name).run(terminal).catch((err: Error) => terminal.say(`✗ ${err.message}`));
  },
});

const enterKeys = (harnessDir: string, name: string): Step => ({
  label: "informar as chaves",
  async run(terminal) {
    const def = await find(harnessDir, name);
    if (def.help) terminal.say(def.help);
    terminal.say("As chaves ficam só nesta máquina e não entram no ambiente dos agentes.");
    const answers = await askKeys(terminal, def);
    if (!Object.keys(answers).length) return;
    const keys = { ...(await savedKeys())[def.keyring], ...answers };
    const filled = def.withKeys(keys);
    if (!filled.missing.length && def.oauth) {
      await saveKeys(def.keyring, keys);
      return enterAccount(harnessDir, name).run(terminal);
    }
    if (!filled.missing.length) {
      terminal.say("Conectando…");
      const status = await probe(filled, TRY_TIMEOUT_MS);
      terminal.say(status.state === "ok" ? `✓ ${describeTools(status)}` : `✗ ${status.detail}`);
      if (status.state !== "ok" && !(await terminal.confirm("Guardar mesmo assim"))) return;
    }
    await saveKeys(def.keyring, keys);
  },
});

const enterAccount = (harnessDir: string, name: string): Step => ({
  label: "entrar na conta",
  command: "login no navegador",
  async run(terminal) {
    await signIn(await find(harnessDir, name), (page) => {
      openInBrowser(page);
      terminal.say(`Conclua o login no navegador. Se ele não abriu, use este endereço:\n${page}`);
    });
  },
});

const removalLabel = ({ url, fields, oauth }: McpServerDef, owned: boolean): string => {
  if (owned) return "remover o servidor";
  if (url && (oauth || !fields.length)) return "sair da conta";
  return fields.length ? "esquecer as chaves" : "desligar dos agentes";
};

const forget = (def: McpServerDef, owned: boolean): Step => ({
  label: removalLabel(def, owned),
  async run(terminal) {
    const { name, url, keyring } = def;
    if (!(await terminal.confirm(owned ? `Remover ${name} e apagar as chaves dele` : `Apagar o acesso a ${name} guardado nesta máquina`))) return;
    if (keyring === name) await forgetKeys(name);
    if (url) await logout(url);
    if (owned) await removeServer(name);
    await grantServer(name, [], false);
  },
});

const installUv = (harnessDir: string, name: string): Step => ({
  label: "instalar e configurar",
  command: uvInstaller.command,
  async run(terminal) {
    await install(terminal, uvInstaller);
    if ((await find(harnessDir, name)).missing.length) await enterKeys(harnessDir, name).run(terminal);
  },
});

async function healthOf(def: McpServerDef, linked: boolean): Promise<Health> {
  if (def.command === "uvx" && !(await onPath("uvx"))) return { state: "install", detail: "falta o uv, que abre este servidor", linked };
  if (def.missing.length) return { state: "setup", detail: `falta ${def.missing.join(", ")}`, linked };
  if (!def.url) return { state: "unverified", detail: def.fields.length ? "chave guardada" : "não pede chave", linked };
  if (isFromCatalog(def) && !(await hasLogin(def.url))) return { state: "login", detail: "Enter abre o navegador para você entrar", linked };
  const status = await probe(def, CHECK_TIMEOUT_MS);
  if (status.state === "ok") return { state: "ok", detail: `${status.tools.length} ferramenta(s)`, linked };
  return { state: status.state === "auth" ? "login" : "offline", detail: status.detail, linked };
}

const usage = ({ using, available }: ServerUsers): string => (using.length ? ` · usado por ${using.join(", ")}` : available.length ? " · nenhum agente usa ainda" : "");

async function serverConnection(harnessDir: string, def: McpServerDef): Promise<Connection> {
  const { name, fields } = def;
  const { using, available } = await usersOf(harnessDir, name);
  const owned = def.source === OWN_SOURCE;
  const keys = fields.length ? enterKeys(harnessDir, name) : undefined;
  const turnOn = !using.length && available.length ? choosesUsers(harnessDir, name, "ligar para os agentes") : undefined;
  const steps: Partial<Record<Health["state"], Step>> = { install: installUv(harnessDir, name), setup: keys, login: keys && !def.oauth ? keys : enterAccount(harnessDir, name), offline: keys, ok: turnOn, unverified: turnOn };
  const openers: Health["state"][] = ["install", "setup", "login"];
  for (const state of openers) if (steps[state]) steps[state] = thenChooseUsers(steps[state], harnessDir, name);
  return {
    id: `mcp:${name}`,
    label: name,
    group: isFromCatalog(def) && !using.length && !(await isLinked(def)) ? "catalog" : "tools",
    configure: keys && { ...keys, label: "trocar as chaves" },
    remove: forget(def, owned),
    share: using.length ? choosesUsers(harnessDir, name) : undefined,
    async check() {
      const [now, users] = await Promise.all([find(harnessDir, name), usersOf(harnessDir, name)]);
      const health = await healthOf(now, owned || users.granted || (await isLinked(now)));
      return isUsable(health) ? { ...health, detail: `${health.detail}${usage(users)}` } : health;
    },
    nextStep: ({ state }) => steps[state],
    async test() {
      const status = await probe(await find(harnessDir, name), TRY_TIMEOUT_MS);
      if (status.state !== "ok") throw new Error(status.detail);
      return describeTools(status);
    },
  };
}

export async function mcpConnections(harnessDir: string): Promise<Connection[]> {
  const all = await Promise.all((await discoverMcp({ harnessDir })).map((def) => serverConnection(harnessDir, def)));
  return [...all.filter(({ group }) => group === "tools"), ...all.filter(({ group }) => group === "catalog")];
}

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
    if ((await discoverMcp({ harnessDir })).some((server) => server.name === name && server.source !== CATALOG_SOURCE)) throw new Error(`já existe um servidor ${name}`);
    const target = await terminal.ask(`Endereço (https://…), comando que abre o servidor ou nome de um de fábrica para copiar (${Object.keys(MCP_CATALOG).join(", ")}): `);
    if (!target) return;
    if (maskSecrets(target) !== target) throw new Error("há uma chave aí: escreva ${NOME_DA_CHAVE} no lugar dela, e o valor é pedido em seguida");
    const server = MCP_CATALOG[target] ?? (await (/^https?:/i.test(target) ? askRemote(terminal, name, target) : askLocal(terminal, target)));
    await saveServer(name, server);
    if (resolveServer(name, server, OWN_SOURCE, {}).fields.length) await enterKeys(harnessDir, name).run(terminal);
  },
});
