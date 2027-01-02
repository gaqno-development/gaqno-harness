import { askCodex } from "./codex-server.js";
import { pulledModels, spawnCapture } from "./providers.js";
import { SlowValue } from "./slow-value.js";

const LIST_TIMEOUT_MS = 20_000;
const KEEP_MS = 60 * 60_000;
const MODEL_ID = /^[\w~.-]+(\/[\w~.:-]+)+$/;
const OPENROUTER_MODELS = "https://openrouter.ai/api/v1/models";

interface CodexModel {
  id: string;
  hidden?: boolean;
}

export const codexModels = (answer: unknown): string[] => ((answer as { data?: CodexModel[] })?.data ?? []).filter(({ hidden }) => !hidden).map(({ id }) => id);
export const opencodeModels = (stdout: string): string[] => stdout.split("\n").map((line) => line.trim()).filter((line) => MODEL_ID.test(line));

async function openrouterModels(): Promise<string[]> {
  const res = await fetch(OPENROUTER_MODELS, { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`OpenRouter respondeu ${res.status}`);
  return ((await res.json()) as { data?: { id: string }[] }).data?.map(({ id }) => id) ?? [];
}

const LISTS: Record<string, () => Promise<string[]>> = {
  "claude-code": async () => ["opus", "sonnet", "haiku", "fable"],
  codex: async () => codexModels(await askCodex("model/list", LIST_TIMEOUT_MS, {})),
  opencode: async () => opencodeModels((await spawnCapture("opencode", ["models"], process.cwd(), LIST_TIMEOUT_MS)).stdout),
  ollama: async () => pulledModels(),
  openrouter: openrouterModels,
};

export class ModelCatalog {
  private readonly reads = new Map<string, SlowValue<string[]>>();

  constructor(private readonly lists: Record<string, () => Promise<string[]>> = LISTS) {}

  async of(provider: string): Promise<string[]> {
    const read = this.read(provider);
    if (read && !read.value) await read.refresh();
    return read?.value ?? [];
  }

  peek(providers: string[]): Record<string, string[]> {
    return Object.fromEntries([...new Set(providers)].map((provider) => [provider, this.read(provider)?.peek() ?? []]));
  }

  private read(provider: string): SlowValue<string[]> | undefined {
    const list = this.lists[provider];
    if (!list) return undefined;
    const read = this.reads.get(provider) ?? new SlowValue(list, KEEP_MS);
    this.reads.set(provider, read);
    return read;
  }
}
