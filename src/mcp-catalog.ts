import { hasLogin } from "./mcp-oauth.js";
import { savedKeys } from "./mcp-own.js";
import type { McpServerDef, RawServer } from "./mcp.js";

export const CATALOG_SOURCE = "de fábrica";

const local = (command: string, args: string[], env: Record<string, string> = {}, help?: string): RawServer => ({ command, args, env, help });
const remote = (url: string): RawServer => ({ type: "http", url });

const GOOGLE_SCOPE = "https://www.googleapis.com/auth/";
const GOOGLE_HELP = `O Google pede um cliente OAuth seu, que vale para os seis servidores Google:
1. Em console.cloud.google.com, ative no projeto a API e o serviço MCP do produto.
2. Em Credenciais, crie um ID do cliente OAuth do tipo "App para computador".
3. Cole aqui o ID e a chave secreta. Em seguida o navegador abre para você entrar.`;

const google = (product: string, ...scopes: string[]): RawServer => ({
  ...remote(`https://${product}mcp.googleapis.com/mcp/v1`),
  keyring: "google",
  help: GOOGLE_HELP,
  oauth: {
    clientId: "${GOOGLE_CLIENT_ID}",
    clientSecret: "${GOOGLE_CLIENT_SECRET}",
    scopes: scopes.map((scope) => `${GOOGLE_SCOPE}${scope}`),
    params: { access_type: "offline", prompt: "consent" },
  },
});

export const MCP_CATALOG: Record<string, RawServer> = {
  apollo: remote("https://mcp.apollo.io/mcp"),
  atlassian: remote("https://mcp.atlassian.com/v2/mcp"),
  canva: remote("https://mcp.canva.com/mcp"),
  "chrome-devtools": local("npx", ["-y", "chrome-devtools-mcp"]),
  codegraph: local("npx", ["-y", "@colbymchenry/codegraph", "serve", "--mcp", "--no-telemetry"]),
  elevenlabs: local("uvx", ["elevenlabs-mcp"], { ELEVENLABS_API_KEY: "${ELEVENLABS_API_KEY}" }, "Crie a chave em elevenlabs.io/app/settings/api-keys."),
  expo: remote("https://mcp.expo.dev/mcp"),
  gmail: google("gmail", "gmail.readonly", "gmail.compose", "gmail.modify"),
  "google-calendar": google("calendar", "calendar.calendarlist.readonly", "calendar.events.freebusy", "calendar.events.readonly", "calendar.events"),
  "google-docs": google("docs", "drive.readonly", "drive.file", "documents.readonly", "documents"),
  "google-drive": google("drive", "drive.readonly", "drive.file"),
  "google-sheets": google("sheets", "drive.readonly", "drive.file", "spreadsheets.readonly", "spreadsheets"),
  "google-slides": google("slides", "drive.readonly", "drive.file", "presentations.readonly", "presentations"),
  grafana: local("uvx", ["mcp-grafana"], { GRAFANA_URL: "${GRAFANA_URL}", GRAFANA_SERVICE_ACCOUNT_TOKEN: "${GRAFANA_SERVICE_ACCOUNT_TOKEN}" }, "No Grafana, crie uma conta de serviço e um token para ela. O papel Viewer basta para ler."),
  hubpost: remote("https://mcp.hubpost.co/mcp"),
  keycloak: local(
    "npx",
    ["-y", "keycloak-model-context-protocol"],
    { KEYCLOAK_URL: "${KEYCLOAK_URL}", KEYCLOAK_ADMIN: "${KEYCLOAK_ADMIN}", KEYCLOAK_ADMIN_PASSWORD: "${KEYCLOAK_ADMIN_PASSWORD}", KEYCLOAK_MCP_READ_ONLY: "true" },
    "Use o endereço do Keycloak e uma conta de administrador. Ele abre só para leitura; para permitir escrita, responda false na última pergunta.",
  ),
  "mcp-atlassian": local(
    "uvx",
    ["mcp-atlassian"],
    {
      JIRA_URL: "${JIRA_BASE_URL}",
      JIRA_USERNAME: "${JIRA_EMAIL}",
      JIRA_API_TOKEN: "${JIRA_API_TOKEN}",
      CONFLUENCE_URL: "${JIRA_BASE_URL}/wiki",
      CONFLUENCE_USERNAME: "${JIRA_EMAIL}",
      CONFLUENCE_API_TOKEN: "${JIRA_API_TOKEN}",
    },
    "Com o quadro do Jira conectado, ele já usa a mesma chave. Para criar outra: id.atlassian.com/manage-profile/security/api-tokens.",
  ),
  motion: remote("https://mcp.motion.so/mcp"),
  postgres: local("uvx", ["postgres-mcp", "--access-mode=restricted"], { DATABASE_URI: "${DATABASE_URI}" }, "Endereço no formato postgresql://usuario:senha@servidor:5432/banco. O servidor abre só para leitura."),
  sentry: remote("https://mcp.sentry.dev/mcp"),
  "wispr-flow": remote("https://api.wisprflow.ai/connect/mcp"),
};

export const isFromCatalog = ({ source }: Pick<McpServerDef, "source">): boolean => source === CATALOG_SOURCE;

export async function isLinked(def: McpServerDef): Promise<boolean> {
  if (def.url && (await hasLogin(def.url))) return true;
  return !def.oauth && Boolean((await savedKeys())[def.keyring]);
}

export async function serversInUse(defs: McpServerDef[], cited: string[] = []): Promise<McpServerDef[]> {
  const names = new Set(cited.map((entry) => entry.split("/")[0]));
  const used = await Promise.all(defs.map(async (def) => !isFromCatalog(def) || names.has(def.name) || isLinked(def)));
  return defs.filter((_, i) => used[i]);
}
