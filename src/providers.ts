import { agentEnv } from "./secrets.js";
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync } from "node:fs";
import { LIVE_ARGS, LiveSession } from "./live.js";
import { isStopping, processStart, supervise } from "./children.js";
import { parseCpuTicks, parseVmHwmKb } from "./sysinfo.js";
import { antigravityParser, claudeParser, codexParser, opencodeParser, parseAll, streamFeed, TASK_TOOLS, type StreamSnapshot } from "./transcript.js";
import { onPath } from "./path.js";
import { claudeGatewayConfig, codexGatewayArgs, opencodeConfig } from "./mcp.js";
import { chatWithTools, type ChatMessage } from "./toolloop.js";
import { STEP_TIMEOUT_MS, TIMED_OUT_EXIT, type Provider, type ProviderRunInput, type ProviderRunResult } from "./types.js";

interface CaptureResult {
  stdout: string;
  stderr: string;
  code: number;
  cpuMs?: number;
  peakMemMb?: number;
}

/**
 * Spawn com medição de recursos do filho via /proc (Linux): amostra o
 * VmHWM (pico de RAM) a cada 200ms e lê utime+stime no fim. Fora do
 * Linux, os campos voltam ausentes — nunca estimados.
 */
export function spawnCapture(cmd: string, args: string[], cwd: string, timeoutMs = STEP_TIMEOUT_MS, onStdoutChunk?: (chunk: string) => void, env?: NodeJS.ProcessEnv, onChild?: ProviderRunInput["onChild"], onStdin?: (child: ChildProcess) => void): Promise<CaptureResult> {
  return new Promise((resolve, reject) => {
    if (isStopping()) return reject(new Error("o harness está encerrando: nenhum agente novo começa."));
    // Grupo próprio: o Ctrl+C do terminal chega só ao harness, que encerra
    // o agente e os filhos dele em ordem (ver children.ts).
    const child = spawn(cmd, args, { cwd, stdio: [onStdin ? "pipe" : "ignore", "pipe", "pipe"], env: env ?? agentEnv(), detached: process.platform !== "win32" }) as ChildProcessWithoutNullStreams;
    child.stdout.setEncoding("utf8"); // acento partido entre dois chunks não pode virar outro caractere
    const terminate = supervise(child);
    const start = child.pid ? processStart(child.pid) : undefined;
    onStdin?.(child);
    onChild?.(() => terminate("SIGINT"), child.pid && start ? { pid: child.pid, start } : undefined);
    let expired = false;
    const timer = setTimeout(() => ((expired = true), terminate("SIGTERM")), timeoutMs);
    let stdout = "";
    let stderr = "";
    let peakKb = 0;
    let lastTicks: number | undefined;
    const sampler = child.pid
      ? setInterval(() => {
          try {
            const kb = parseVmHwmKb(readFileSync(`/proc/${child.pid}/status`, "utf8"));
            if (kb && kb > peakKb) peakKb = kb;
            // O /proc some quando o processo fecha: guarda os ticks a cada
            // amostra em vez de tentar ler no close (erro ≤ 200ms, honesto).
            const ticks = parseCpuTicks(readFileSync(`/proc/${child.pid}/stat`, "utf8"));
            if (ticks !== undefined) lastTicks = ticks;
          } catch {
            // processo já saiu ou /proc indisponível: para de amostrar
            clearInterval(sampler);
          }
        }, 200)
      : undefined;
    child.stdout.on("data", (d) => {
      stdout += d;
      onStdoutChunk?.(d.toString());
    });
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      if (sampler) clearInterval(sampler);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (sampler) clearInterval(sampler);
      const cpuMs = lastTicks !== undefined ? (lastTicks / 100) * 1000 : undefined;
      resolve({ stdout, stderr, code: expired ? TIMED_OUT_EXIT : (code ?? 1), cpuMs, peakMemMb: peakKb ? peakKb / 1024 : undefined });
    });
  });
}

/** O mesmo processo com o stdin aberto e ligado à sessão viva; o tempo esperando a pessoa não conta no limite. */
async function runLive(live: LiveSession, args: string[], input: ProviderRunInput, env: NodeJS.ProcessEnv, progress?: (chunk: string) => void): Promise<CaptureResult> {
  let stopLimit = () => {};
  let expired = false;
  const onChunk = (chunk: string) => {
    live.feed(chunk);
    progress?.(chunk);
  };
  const onChild: ProviderRunInput["onChild"] = (kill, child) => {
    const stop = live.wrapKill(kill);
    stopLimit = live.limit(input.timeoutMs ?? STEP_TIMEOUT_MS, () => ((expired = true), stop()));
    input.onChild?.(stop, child);
  };
  try {
    const result = await spawnCapture("claude", args, input.cwd, 2 ** 31 - 1, onChunk, env, onChild, (child) => live.attach(child, input.prompt));
    return expired ? { ...result, code: TIMED_OUT_EXIT } : result;
  } finally {
    stopLimit();
    live.dispose();
  }
}

/** Plugins do Claude Code que os agentes não usam: cada um pesa no começo de toda conversa. */
const skippedPlugins = (): string[] => (process.env.HARNESS_CLAUDE_SKIP_PLUGINS ?? "").split(",").map((p) => p.trim()).filter(Boolean);

/** Claude Code via o CLI `claude -p` com saída JSON (traz custo e uso). */
export const claudeCodeProvider: Provider = {
  id: "claude-code",
  resumable: true,
  handsOn: true,
  async available() {
    const ok = await onPath("claude");
    return { ok, detail: ok ? "CLI claude no PATH" : "CLI claude não encontrado no PATH" };
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const started = Date.now();
    const live = input.live && new LiveSession(input.live);
    // Mensagem começando com "-" seria lida como opção pelo CLI: o espaço na frente evita.
    const prompt = input.prompt.startsWith("-") ? ` ${input.prompt}` : input.prompt;
    // No modo -p o CLI só oferece a lista de tarefas quando ela é pedida pelo nome; ela não toca em nada fora da sessão.
    const args = [...(live ? LIVE_ARGS : ["-p", prompt, "--output-format", "stream-json", "--verbose"]), "--forward-subagent-text", "--allowedTools", [...TASK_TOOLS, ...(input.mcp?.gateway ? ["mcp__harness"] : [])].join(",")];
    if (input.mcp) args.push("--mcp-config", claudeGatewayConfig(input.mcp.gateway), ...(input.mcp.only ? ["--strict-mcp-config"] : []));
    if (input.resume) args.unshift("--resume", input.resume);
    if (input.model) args.push("--model", input.model);
    if (input.effort) args.push("--effort", input.effort);
    const skipped = skippedPlugins();
    if (skipped.length) args.push("--settings", JSON.stringify({ enabledPlugins: Object.fromEntries(skipped.map((p) => [p, false])) }));
    for (const dir of input.pluginDirs ?? []) args.push("--plugin-dir", dir);
    // Sem pedir, o Claude em modo -p não emite blocos de thinking: o
    // MAX_THINKING_TOKENS liga o raciocínio estendido (HARNESS_THINKING_TOKENS ajusta; 0 desliga).
    const env = { ...agentEnv(), MAX_THINKING_TOKENS: process.env.HARNESS_THINKING_TOKENS ?? "10000" };
    const feed = streamFeed(input, claudeParser());
    const { stdout, stderr, code, cpuMs, peakMemMb } = live
      ? await runLive(live, args, input, env, feed.chunk)
      : await spawnCapture("claude", args, input.cwd, input.timeoutMs, feed.chunk, env, input.onChild);
    const parsed = feed.end();
    // Stream sem texto do run (cancelado cedo, por exemplo) não pode despejar o JSONL cru na saída.
    let text = live?.resultText() || parsed.text || (parsed.sawJson ? "" : stdout.trim());
    if (code !== 0 && stderr) text = `${text}\n[stderr] ${stderr.trim()}`.trim();
    return { text, thinking: parsed.thinking, activity: parsed.activity, exitCode: code, durationMs: Date.now() - started, costUsd: parsed.costUsd, tokensUsed: parsed.tokensUsed, limits: parsed.limits, sessionId: parsed.sessionId, cpuMs, peakMemMb };
  },
};

/** Parser do stream-json do Claude Code (a lógica incremental mora em transcript.ts). */
export const parseClaudeStream = (stdout: string): StreamSnapshot => parseAll(claudeParser(), stdout);

/** Parser do --json do Codex. Sem JSONL, o stdout cru é o texto. */
export function parseCodexStream(stdout: string): StreamSnapshot {
  const parsed = parseAll(codexParser(), stdout);
  return parsed.sawJson ? parsed : { ...parsed, text: stdout.trim() };
}

/**
 * Sem pedir, o `codex exec` só lê. Quem assume o trabalho de outro provider grava
 * na pasta do trabalho e no .git dela, que numa worktree mora fora da pasta.
 */
const codexSandbox = async (cwd: string): Promise<string[]> => ["--sandbox", "workspace-write", "--skip-git-repo-check", ...(await gitDirArgs(cwd))];

async function gitDirArgs(cwd: string): Promise<string[]> {
  const git = await spawnCapture("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd, 5_000).catch(() => undefined);
  return git?.code === 0 ? ["--add-dir", git.stdout.trim()] : [];
}

/** Codex via o CLI `codex exec`. */
export const codexProvider: Provider = {
  id: "codex",
  resumable: true,
  handsOn: true,
  async available() {
    const ok = await onPath("codex");
    return { ok, detail: ok ? "CLI codex no PATH" : "CLI codex não encontrado no PATH" };
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const started = Date.now();
    // A pasta de trabalho pode juntar vários repositórios sem ser um: sem a opção, o Codex a recusa. O sandbox continua o mesmo.
    const args = ["exec", "--skip-git-repo-check", ...(input.takeover ? await codexSandbox(input.cwd) : []), ...(input.mcp?.gateway ? codexGatewayArgs(input.mcp.gateway) : []), ...(input.model ? ["--model", input.model] : []), ...(input.effort ? ["--effort", input.effort] : [])];
    if (input.resume) args.push("resume", "--json", "--", input.resume, input.prompt);
    else args.push("--json", "--", input.prompt);
    const feed = streamFeed(input, codexParser());
    const { stdout, stderr, code, cpuMs, peakMemMb } = await spawnCapture("codex", args, input.cwd, input.timeoutMs, feed.chunk, undefined, input.onChild);
    const parsed = feed.end();
    const text = parsed.text || (parsed.sawJson ? "" : stdout.trim()) || stderr.trim();
    return { text, thinking: parsed.thinking, activity: parsed.activity, exitCode: code, durationMs: Date.now() - started, sessionId: parsed.sessionId, cpuMs, peakMemMb };
  },
};

/** Mensagem começando com "-" seria lida como opção pelo CLI. */
const asArgument = (prompt: string): string => (prompt.startsWith("-") ? ` ${prompt}` : prompt);

const OPENCODE_MAJOR = 2;
let opencodeChecked = false;

/** A versão instalada do OpenCode, se for anterior à que o harness sabe usar: a 1 recusa as opções daqui. */
export async function outdatedOpencode(): Promise<string | undefined> {
  if (opencodeChecked) return undefined;
  const { stdout } = await spawnCapture("opencode", ["--version"], process.cwd(), 10_000).catch(() => ({ stdout: "" }));
  const [version, major] = /(\d+)\.\d+\.\d+/.exec(stdout) ?? [];
  if (version && Number(major) < OPENCODE_MAJOR) return version;
  opencodeChecked = Boolean(version);
  return undefined;
}

/**
 * OpenCode via `opencode run`. `--standalone`: um servidor só deste run, que
 * recebe a configuração daqui e morre com ele. `--auto`: não há quem aprove no
 * meio do caminho; o que a configuração recusa continua recusado.
 */
export const opencodeProvider: Provider = {
  id: "opencode",
  resumable: true,
  handsOn: true,
  async available() {
    const ok = await onPath("opencode");
    const outdated = ok && (await outdatedOpencode());
    if (outdated) return { ok: false, detail: `OpenCode ${outdated} é antigo para o harness: atualize em connect` };
    const model = process.env.HARNESS_OPENCODE_MODEL;
    return { ok, detail: ok ? `CLI opencode no PATH${model ? ` · padrão: ${model}` : ""}` : "CLI opencode não encontrado no PATH" };
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const started = Date.now();
    const model = input.model ?? process.env.HARNESS_OPENCODE_MODEL;
    const args = ["run", "--standalone", "--auto", "--thinking", "--format", "json", ...(model ? ["--model", model] : []), ...(input.resume ? ["--session", input.resume] : []), asArgument(input.prompt)];
    const feed = streamFeed(input, opencodeParser());
    const { stdout, stderr, code, cpuMs, peakMemMb } = await spawnCapture("opencode", args, input.cwd, input.timeoutMs, feed.chunk, { ...agentEnv(), OPENCODE_CONFIG_CONTENT: opencodeConfig(input.mcp) }, input.onChild);
    const parsed = feed.end();
    const text = parsed.text || (parsed.sawJson ? "" : stdout.trim()) || (code !== 0 ? stderr.trim() : "");
    return { text, thinking: parsed.thinking, activity: parsed.activity, exitCode: code, durationMs: Date.now() - started, costUsd: parsed.costUsd, tokensUsed: parsed.tokensUsed, sessionId: parsed.sessionId, cpuMs, peakMemMb };
  },
};

/**
 * Antigravity via `agy -p`. Modo `auto`: trabalha na pasta e roda comandos na
 * sandbox dele; o que pediria aprovação é recusado, e o aviso vai para o stderr.
 * O CLI não aceita MCP por rodada, então o agente roda sem o portão.
 */
export const antigravityProvider: Provider = {
  id: "antigravity",
  resumable: true,
  handsOn: true,
  async available() {
    const ok = await onPath("agy");
    return { ok, detail: ok ? "CLI agy no PATH" : "CLI agy não encontrado no PATH" };
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const started = Date.now();
    const args = ["-p", asArgument(input.prompt), "--output-format", "stream-json", "--mode", "auto", ...(await gitDirArgs(input.cwd)), ...(input.model ? ["--model", input.model] : []), ...(input.resume ? ["--conversation", input.resume] : [])];
    const feed = streamFeed(input, antigravityParser());
    const { stdout, stderr, code, cpuMs, peakMemMb } = await spawnCapture("agy", args, input.cwd, input.timeoutMs, feed.chunk, undefined, input.onChild);
    const parsed = feed.end();
    let text = parsed.text || (parsed.sawJson ? "" : stdout.trim());
    // Com saída 0, o stderr só interessa quando diz que uma ferramenta foi recusada.
    if (stderr.trim() && (code !== 0 || /denied|permission/i.test(stderr))) text = `${text}\n[stderr] ${stderr.trim()}`.trim();
    return { text, thinking: parsed.thinking, activity: parsed.activity, exitCode: code, durationMs: Date.now() - started, tokensUsed: parsed.tokensUsed, sessionId: parsed.sessionId, cpuMs, peakMemMb };
  },
};

/** OpenRouter via API (chat completions). Modelo vem do agente; sem agente, o default é um mini barato. */
export const openRouterProvider: Provider = {
  id: "openrouter",
  async available() {
    const ok = Boolean(process.env.OPENROUTER_API_KEY);
    return { ok, detail: ok ? "OPENROUTER_API_KEY presente" : "OPENROUTER_API_KEY ausente" };
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const started = Date.now();
    const key = process.env.OPENROUTER_API_KEY;
    if (!key) throw new Error("OPENROUTER_API_KEY não definida no ambiente.");
    const model = input.model ?? "deepseek/deepseek-chat";
    const abort = new AbortController();
    input.onChild?.(() => abort.abort());
    const gateway = input.mcp?.gateway && input.mcp.open();
    let status = 0;
    let costUsd: number | undefined;
    let tokensUsed: number | undefined;
    try {
      const reply = await chatWithTools(
        input.prompt,
        gateway,
        async (messages, tools) => {
          const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            signal: abort.signal,
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({ model, messages, tools, usage: { include: true } }),
          });
          if (!res.ok) {
            status = res.status;
            return { role: "assistant", content: `OpenRouter respondeu ${res.status}: ${(await res.text()).slice(0, 500)}` };
          }
          const data = (await res.json()) as { choices?: { message?: ChatMessage }[]; usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number } };
          if (data.usage) {
            if (data.usage.cost !== undefined) costUsd = (costUsd ?? 0) + data.usage.cost;
            tokensUsed = (tokensUsed ?? 0) + (data.usage.prompt_tokens ?? 0) + (data.usage.completion_tokens ?? 0);
          }
          return data.choices?.[0]?.message ?? { role: "assistant", content: "" };
        },
        (name) => void input.onProgress?.({ activity: name }),
        abort.signal,
      );
      return { text: reply.content ?? "", thinking: (reply.reasoning as string) || undefined, exitCode: status ? 1 : 0, durationMs: Date.now() - started, costUsd, tokensUsed };
    } finally {
      gateway?.close();
    }
  },
};

/** Provedor de mentira pra teste e smoke: devolve o prompt montado, sem gastar token. */
export const fakeProvider: Provider = {
  id: "fake",
  async available() {
    return { ok: true, detail: "sempre disponível (não executa nada)" };
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    return { text: `[fake] prompt recebido com ${input.prompt.length} caracteres.`, exitCode: 0, durationMs: 1, costUsd: 0 };
  },
};

const ollamaHost = (): string => process.env.OLLAMA_HOST ?? "http://localhost:11434";

/** Os modelos baixados no servidor do Ollama. */
async function pulledModels(host: string): Promise<string[]> {
  const res = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(3_000) });
  if (!res.ok) throw new Error(`Ollama respondeu ${res.status} em ${host}`);
  return ((await res.json()) as { models?: { name: string }[] }).models?.map((m) => m.name) ?? [];
}

/** Sem a etiqueta, o Ollama entende `:latest`. */
const sameModel = (a: string, b: string): boolean => (a.includes(":") ? a : `${a}:latest`) === (b.includes(":") ? b : `${b}:latest`);

/**
 * Ollama: IA local, sem chave e sem custo. Fala com o servidor em
 * OLLAMA_HOST (default http://localhost:11434); o modelo vem do
 * frontmatter do agente, de OLLAMA_MODEL ou, sem os dois, é o primeiro
 * que estiver baixado.
 */
export const ollamaProvider: Provider = {
  id: "ollama",
  async available() {
    const host = ollamaHost();
    const wanted = process.env.OLLAMA_MODEL;
    try {
      const names = await pulledModels(host);
      if (!names.length) return { ok: false, detail: `Ollama em ${host} não tem nenhum modelo: baixe um com ollama pull ${wanted ?? "llama3.1"}` };
      if (wanted && !names.some((name) => sameModel(name, wanted))) return { ok: false, detail: `Ollama em ${host} não tem o modelo ${wanted}: baixe com ollama pull ${wanted}, ou escolha um destes: ${names.slice(0, 3).join(", ")}` };
      return { ok: true, detail: `Ollama em ${host} · ${names.length} modelo(s): ${names.slice(0, 3).join(", ")}` };
    } catch (err) {
      const { message } = err as Error;
      return { ok: false, detail: message.startsWith("Ollama respondeu") ? message : `Ollama fora do ar em ${host} — instale em ollama.com e rode: ollama serve` };
    }
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const host = ollamaHost();
    const model = input.model ?? process.env.OLLAMA_MODEL ?? (await pulledModels(host).catch(() => []))[0] ?? "llama3.1";
    const started = Date.now();
    const abort = new AbortController();
    input.onChild?.(() => abort.abort());
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(input.timeoutMs ?? STEP_TIMEOUT_MS)]);
    const gateway = input.mcp?.gateway && input.mcp.open();
    let failed = false;
    try {
      const reply = await chatWithTools(
        input.prompt,
        gateway,
        async (messages, tools) => {
          const res = await fetch(`${host}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, messages, tools, stream: false }), signal });
          if (!res.ok) {
            failed = true;
            const reason = res.status === 404 ? `não tem o modelo ${model}. Baixe com: ollama pull ${model}` : `respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`;
            return { role: "assistant", content: `Ollama ${reason}` };
          }
          return ((await res.json()) as { message?: ChatMessage }).message ?? { role: "assistant", content: "" };
        },
        (name) => void input.onProgress?.({ activity: name }),
        signal,
      );
      return { text: reply.content ?? "", thinking: (reply.thinking as string) || undefined, exitCode: failed ? 1 : 0, durationMs: Date.now() - started, costUsd: 0 };
    } finally {
      gateway?.close();
    }
  },
};

export const PROVIDERS: Record<string, Provider> = {
  [claudeCodeProvider.id]: claudeCodeProvider,
  [codexProvider.id]: codexProvider,
  [opencodeProvider.id]: opencodeProvider,
  [antigravityProvider.id]: antigravityProvider,
  [openRouterProvider.id]: openRouterProvider,
  [ollamaProvider.id]: ollamaProvider,
  [fakeProvider.id]: fakeProvider,
};

export function getProvider(id: string): Provider {
  const provider = PROVIDERS[id];
  if (!provider) throw new Error(`Provider desconhecido: "${id}". Disponíveis: ${Object.keys(PROVIDERS).join(", ")}.`);
  return provider;
}
