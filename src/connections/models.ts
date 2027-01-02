import { onPath } from "../path.js";
import { forgetConfig, loadConfig, rememberConfig } from "../config.js";
import { chooseFrom } from "./choose.js";
import { install, runDetached, scriptInstaller, waitUntil } from "./install.js";
import { testProvider } from "./provider-test.js";
import type { Connection, HealthState, Step, Validation } from "./types.js";

const CHECK_TIMEOUT_MS = 8_000;
const DEFAULT_OLLAMA_HOST = "http://localhost:11434";
const DEFAULT_OLLAMA_MODEL = "llama3.1";

/** Valida a chave do OpenRouter na API de verdade (GET /auth/key). */
export async function validateOpenRouterKey(key: string, fetchFn: typeof fetch = fetch): Promise<Validation> {
  try {
    const res = await fetchFn("https://openrouter.ai/api/v1/auth/key", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (!res.ok) return { ok: false, detail: `a API respondeu ${res.status} (chave recusada)` };
    const { data } = (await res.json()) as { data?: { usage?: number; limit?: number | null } };
    const limit = data?.limit == null ? "sem teto" : `teto US$ ${data.limit}`;
    return { ok: true, detail: `uso US$ ${(data?.usage ?? 0).toFixed(2)} · ${limit}` };
  } catch (err) {
    return { ok: false, unreachable: true, detail: `sem resposta da API (${(err as Error).message})` };
  }
}

const enterOpenRouterKey: Step = {
  label: "informar a chave",
  async run(terminal) {
    terminal.say("Crie a chave em openrouter.ai/keys.");
    const key = await terminal.askSecret("Chave de API (Enter desiste): ");
    if (!key) return;
    const validation = await validateOpenRouterKey(key);
    if (!validation.ok) throw new Error(validation.detail);
    await rememberConfig({ openrouterApiKey: key });
  },
};

const removeOpenRouterKey: Step = {
  label: "remover a chave",
  async run(terminal) {
    if (!(await terminal.confirm("Apagar a chave do OpenRouter guardada nesta máquina"))) return;
    await forgetConfig(["openrouterApiKey"]);
    if (process.env.OPENROUTER_API_KEY) throw new Error("a chave guardada foi apagada, mas o seu shell ainda define OPENROUTER_API_KEY: remova de lá também");
  },
};

export const openRouterConnection: Connection = {
  id: "openrouter",
  label: "OpenRouter",
  group: "model",
  configure: { ...enterOpenRouterKey, label: "trocar a chave" },
  remove: removeOpenRouterKey,
  async check() {
    const key = process.env.OPENROUTER_API_KEY ?? (await loadConfig()).openrouterApiKey;
    if (!key) return { state: "setup", detail: "sem chave de API" };
    const { ok, unreachable, detail } = await validateOpenRouterKey(key);
    if (ok) return { state: "ok", detail, linked: true };
    if (unreachable) return { state: "offline", detail, linked: true };
    return { state: "setup", detail, linked: true };
  },
  nextStep: ({ state }) => (state === "ok" ? undefined : enterOpenRouterKey),
  test: () => testProvider("openrouter"),
};

const ollamaHost = async (): Promise<string> => (process.env.OLLAMA_HOST ?? (await loadConfig()).ollama?.host ?? DEFAULT_OLLAMA_HOST).replace(/\/$/, "");

/** Os modelos instalados; undefined quando o servidor não responde. */
export async function ollamaModels(host: string, fetchFn: typeof fetch = fetch): Promise<string[] | undefined> {
  try {
    const res = await fetchFn(`${host}/api/tags`, { signal: AbortSignal.timeout(3_000) });
    if (!res.ok) return undefined;
    return ((await res.json()) as { models?: { name: string }[] }).models?.map((model) => model.name) ?? [];
  } catch {
    return undefined;
  }
}

const ollamaInstaller = scriptInstaller("https://ollama.com/install.sh", "sh", "zstd");
const isLocal = (host: string): boolean => ["localhost", "127.0.0.1", "[::1]"].includes(URL.canParse(host) ? new URL(host).hostname : "");

const serveOllama: Step = {
  label: "ligar o servidor",
  command: "ollama serve",
  async run(terminal) {
    const host = await ollamaHost();
    if (!isLocal(host)) throw new Error(`o Ollama está configurado em outra máquina (${host}): ligue o servidor lá`);
    const answers = async () => Boolean(await ollamaModels(host));
    // O instalador costuma deixar o serviço ligado: só liga à mão se ele não responder.
    if (await waitUntil(answers, 4)) return;
    await runDetached(terminal, "ollama serve");
    if (!(await waitUntil(answers))) throw new Error("o servidor não respondeu. Para ver o motivo, rode: ollama serve");
  },
};

const installOllama: Step = {
  label: "instalar",
  command: ollamaInstaller.command,
  async run(terminal) {
    await install(terminal, ollamaInstaller);
    await serveOllama.run(terminal);
    if (!(await ollamaModels(await ollamaHost()))?.length) await pullOllamaModel.run(terminal);
  },
};

const pullOllamaModel: Step = {
  label: "baixar um modelo",
  command: `ollama pull ${DEFAULT_OLLAMA_MODEL}`,
  async run(terminal) {
    if (!(await terminal.confirm(`Baixar o ${DEFAULT_OLLAMA_MODEL} (alguns GB)`))) return;
    const code = await terminal.run("ollama", ["pull", DEFAULT_OLLAMA_MODEL]);
    if (code !== 0) throw new Error(`o download não terminou (saída ${code})`);
    await rememberConfig({ ollama: { host: await ollamaHost(), model: DEFAULT_OLLAMA_MODEL } });
  },
};

const chooseOllamaModel: Step = {
  label: "escolher o modelo",
  async run(terminal) {
    const host = await ollamaHost();
    const model = await chooseFrom(terminal, "Modelo", (await ollamaModels(host)) ?? []);
    if (model) await rememberConfig({ ollama: { host, model } });
  },
};

const OLLAMA_STEPS: Partial<Record<HealthState, Step>> = { install: installOllama, offline: serveOllama, setup: pullOllamaModel };

export const ollamaConnection: Connection = {
  id: "ollama",
  label: "Ollama",
  group: "model",
  configure: chooseOllamaModel,
  async check() {
    const host = await ollamaHost();
    const models = await ollamaModels(host);
    if (!models && isLocal(host) && !(await onPath("ollama"))) return { state: "install", detail: "não instalado" };
    if (!models) return { state: "offline", detail: `sem servidor em ${host}` };
    if (!models.length) return { state: "setup", detail: "servidor no ar, nenhum modelo instalado" };
    return { state: "ok", detail: `${models.length} modelo(s) · em uso: ${process.env.OLLAMA_MODEL ?? models[0]}` };
  },
  nextStep: ({ state }) => OLLAMA_STEPS[state],
  test: () => testProvider("ollama"),
};
