import { loadConfig, rememberConfig } from "../config.js";
import { chooseFrom } from "./choose.js";
import { testProvider } from "./provider-test.js";
import type { Connection, Step, Validation } from "./types.js";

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
    return { ok: false, detail: `sem resposta da API (${(err as Error).message})` };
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

export const openRouterConnection: Connection = {
  id: "openrouter",
  label: "OpenRouter",
  group: "model",
  configure: { ...enterOpenRouterKey, label: "trocar a chave" },
  async check() {
    const key = process.env.OPENROUTER_API_KEY ?? (await loadConfig()).openrouterApiKey;
    if (!key) return { state: "setup", detail: "sem chave de API" };
    const validation = await validateOpenRouterKey(key);
    return { state: validation.ok ? "ok" : "setup", detail: validation.detail };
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

export const ollamaConnection: Connection = {
  id: "ollama",
  label: "Ollama",
  group: "model",
  configure: chooseOllamaModel,
  async check() {
    const host = await ollamaHost();
    const models = await ollamaModels(host);
    if (!models) return { state: "offline", detail: `sem servidor em ${host} · instale em ollama.com e rode: ollama serve` };
    if (!models.length) return { state: "setup", detail: "servidor no ar, nenhum modelo instalado" };
    return { state: "ok", detail: `${models.length} modelo(s) · em uso: ${process.env.OLLAMA_MODEL ?? models[0]}` };
  },
  nextStep: ({ state }) => (state === "setup" ? pullOllamaModel : undefined),
  test: () => testProvider("ollama"),
};
