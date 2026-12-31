import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync } from "node:fs";
import { LIVE_ARGS, LiveSession } from "./live.js";
import { isStopping, processStart, supervise } from "./children.js";
import { parseCpuTicks, parseVmHwmKb } from "./sysinfo.js";
import { STEP_TIMEOUT_MS, type Provider, type ProviderRunInput, type ProviderRunResult } from "./types.js";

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
function spawnCapture(cmd: string, args: string[], cwd: string, timeoutMs = STEP_TIMEOUT_MS, onStdoutChunk?: (chunk: string) => void, env?: NodeJS.ProcessEnv, onChild?: ProviderRunInput["onChild"], onStdin?: (child: ChildProcess) => void): Promise<CaptureResult> {
  return new Promise((resolve, reject) => {
    if (isStopping()) return reject(new Error("o harness está encerrando: nenhum agente novo começa."));
    // Grupo próprio: o Ctrl+C do terminal chega só ao harness, que encerra
    // o agente e os filhos dele em ordem (ver children.ts).
    const child = spawn(cmd, args, { cwd, stdio: [onStdin ? "pipe" : "ignore", "pipe", "pipe"], env: env ?? process.env, detached: process.platform !== "win32" }) as ChildProcessWithoutNullStreams;
    child.stdout.setEncoding("utf8"); // acento partido entre dois chunks não pode virar outro caractere
    const terminate = supervise(child);
    const start = child.pid ? processStart(child.pid) : undefined;
    onStdin?.(child);
    onChild?.(() => terminate("SIGINT"), child.pid && start ? { pid: child.pid, start } : undefined);
    const timer = setTimeout(() => terminate("SIGTERM"), timeoutMs);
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
      resolve({ stdout, stderr, code: code ?? 1, cpuMs, peakMemMb: peakKb ? peakKb / 1024 : undefined });
    });
  });
}

async function which(cmd: string): Promise<boolean> {
  try {
    const { code } = await spawnCapture("which", [cmd], process.cwd(), 5_000);
    return code === 0;
  } catch {
    return false;
  }
}

/** O mesmo processo com o stdin aberto e ligado à sessão viva; o tempo esperando a pessoa não conta no limite. */
async function runLive(live: LiveSession, args: string[], input: ProviderRunInput, env: NodeJS.ProcessEnv, progress?: (chunk: string) => void): Promise<CaptureResult> {
  let stopLimit = () => {};
  const onChunk = (chunk: string) => {
    live.feed(chunk);
    progress?.(chunk);
  };
  const onChild: ProviderRunInput["onChild"] = (kill, child) => {
    const stop = live.wrapKill(kill);
    stopLimit = live.limit(input.timeoutMs ?? STEP_TIMEOUT_MS, stop);
    input.onChild?.(stop, child);
  };
  try {
    return await spawnCapture("claude", args, input.cwd, 2 ** 31 - 1, onChunk, env, onChild, (child) => live.attach(child, input.prompt));
  } finally {
    stopLimit();
    live.dispose();
  }
}

/** Claude Code via o CLI `claude -p` com saída JSON (traz custo e uso). */
export const claudeCodeProvider: Provider = {
  id: "claude-code",
  async available() {
    const ok = await which("claude");
    return { ok, detail: ok ? "CLI claude no PATH" : "CLI claude não encontrado no PATH" };
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const started = Date.now();
    const live = input.live && new LiveSession(input.live);
    const args = live ? [...LIVE_ARGS] : ["-p", input.prompt, "--output-format", "stream-json", "--verbose"];
    if (input.model) args.push("--model", input.model);
    for (const dir of input.pluginDirs ?? []) args.push("--plugin-dir", dir);
    // Sem pedir, o Claude em modo -p não emite blocos de thinking: o
    // MAX_THINKING_TOKENS liga o raciocínio estendido (HARNESS_THINKING_TOKENS ajusta; 0 desliga).
    const env = { ...process.env, MAX_THINKING_TOKENS: process.env.HARNESS_THINKING_TOKENS ?? "10000" };
    const progress = streamProgress(input, parseClaudeStream);
    const { stdout, stderr, code, cpuMs, peakMemMb } = live
      ? await runLive(live, args, input, env, progress)
      : await spawnCapture("claude", args, input.cwd, input.timeoutMs, progress, env, input.onChild);
    const parsed = parseClaudeStream(stdout);
    let text = live?.resultText() || parsed.text || stdout.trim();
    if (code !== 0 && stderr) text = `${text}\n[stderr] ${stderr.trim()}`.trim();
    return { text, thinking: parsed.thinking, activity: parsed.activity, exitCode: code, durationMs: Date.now() - started, costUsd: parsed.costUsd, tokensUsed: parsed.tokensUsed, cpuMs, peakMemMb };
  },
};

/** Codex via o CLI `codex exec`. */
/** Descreve a ferramenta em uso numa frase curta: "Bash: git status", "Read: src/app.ts". */
function describeTool(name: string, input?: Record<string, unknown>): string {
  if (!input) return name;
  if (name === "Bash" && typeof input.command === "string") return `Bash: ${input.command.slice(0, 60)}`;
  if (typeof input.file_path === "string") return `${name}: ${input.file_path}`;
  if (typeof input.pattern === "string") return `${name}: ${input.pattern.slice(0, 60)}`;
  if (typeof input.path === "string") return `${name}: ${input.path}`;
  return name;
}

/** Parser do stream-json do Claude Code: thinking e texto dos eventos assistant + o result final. */
export function parseClaudeStream(stdout: string): { text: string; thinking?: string; activity?: string; costUsd?: number; tokensUsed?: number } {
  let text = "";
  let thinking = "";
  let activity: string | undefined;
  let costUsd: number | undefined;
  let tokensUsed: number | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as {
        type?: string;
        result?: string;
        total_cost_usd?: number;
        usage?: { input_tokens?: number; output_tokens?: number };
        message?: { content?: { type: string; text?: string; thinking?: string; name?: string; input?: Record<string, unknown> }[] };
      };
      if (event.type === "assistant") {
        for (const block of event.message?.content ?? []) {
          if (block.type === "thinking" && block.thinking) thinking += (thinking ? "\n" : "") + block.thinking;
          if (block.type === "text" && block.text) text += block.text;
          if (block.type === "tool_use" && block.name) activity = describeTool(block.name, block.input);
        }
      }
      if (event.type === "result") {
        if (event.result) text = event.result;
        if (typeof event.total_cost_usd === "number") costUsd = event.total_cost_usd;
        if (event.usage) tokensUsed = (event.usage.input_tokens ?? 0) + (event.usage.output_tokens ?? 0);
      }
    } catch {
      // linha não-JSON no stream: ignora
    }
  }
  return { text, thinking: thinking || undefined, activity, costUsd, tokensUsed };
}

/** Parser do --json do Codex: reasoning vira thinking, agent_message vira texto. Sem JSONL, o stdout cru é o texto. */
export function parseCodexStream(stdout: string): { text: string; thinking?: string; activity?: string } {
  let text = "";
  let thinking = "";
  let activity: string | undefined;
  let sawJson = false;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as { type?: string; item?: { type?: string; text?: string; command?: string } };
      if (event.item?.type === "reasoning" && event.item.text) {
        sawJson = true;
        thinking += (thinking ? "\n" : "") + event.item.text;
      }
      if (event.item?.type === "agent_message" && event.item.text) {
        sawJson = true;
        text = event.item.text;
      }
      if (event.item?.type === "command_execution") {
        sawJson = true;
        activity = `Bash: ${(event.item.command ?? "").slice(0, 60)}`;
      }
    } catch {
      // não é JSONL
    }
  }
  if (!sawJson) return { text: stdout.trim() };
  return { text, thinking: thinking || undefined, activity };
}

/** Alimenta o onProgress a cada linha completa do stream, com o acumulado parcial. */
function streamProgress(input: ProviderRunInput, parse: (acc: string) => { text?: string; thinking?: string; activity?: string }): ((chunk: string) => void) | undefined {
  if (!input.onProgress) return undefined;
  let buffer = "";
  let acc = "";
  return (chunk) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      acc += line + "\n";
      const partial = parse(acc);
      void input.onProgress?.({ text: partial.text, thinking: partial.thinking, activity: partial.activity });
    }
  };
}

export const codexProvider: Provider = {
  id: "codex",
  async available() {
    const ok = await which("codex");
    return { ok, detail: ok ? "CLI codex no PATH" : "CLI codex não encontrado no PATH" };
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const started = Date.now();
    const args = ["exec", "--json", input.prompt];
    if (input.model) args.push("--model", input.model);
    const { stdout, stderr, code, cpuMs, peakMemMb } = await spawnCapture("codex", args, input.cwd, input.timeoutMs, streamProgress(input, parseCodexStream), undefined, input.onChild);
    const parsed = parseCodexStream(stdout);
    const text = parsed.text || stderr.trim();
    return { text, thinking: parsed.thinking, activity: parsed.activity, exitCode: code, durationMs: Date.now() - started, cpuMs, peakMemMb };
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
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      signal: abort.signal,
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: input.prompt }], usage: { include: true } }),
    });
    if (!res.ok) {
      const body = await res.text();
      return { text: `OpenRouter respondeu ${res.status}: ${body.slice(0, 500)}`, exitCode: 1, durationMs: Date.now() - started };
    }
    const data = (await res.json()) as {
      choices?: { message?: { content?: string; reasoning?: string } }[];
      usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number };
    };
    return {
      text: data.choices?.[0]?.message?.content ?? "",
      thinking: data.choices?.[0]?.message?.reasoning || undefined,
      exitCode: 0,
      durationMs: Date.now() - started,
      costUsd: data.usage?.cost,
      tokensUsed: data.usage ? (data.usage.prompt_tokens ?? 0) + (data.usage.completion_tokens ?? 0) : undefined,
    };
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

/**
 * Ollama: IA local, sem chave e sem custo. Fala com o servidor em
 * OLLAMA_HOST (default http://localhost:11434); o modelo vem do
 * frontmatter do agente ou de OLLAMA_MODEL.
 */
export const ollamaProvider: Provider = {
  id: "ollama",
  async available() {
    const host = process.env.OLLAMA_HOST ?? "http://localhost:11434";
    try {
      const res = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(3_000) });
      if (!res.ok) return { ok: false, detail: `Ollama respondeu ${res.status} em ${host}` };
      const data = (await res.json()) as { models?: { name: string }[] };
      const names = (data.models ?? []).map((m) => m.name);
      return { ok: true, detail: `Ollama em ${host} · ${names.length} modelo(s)${names.length ? `: ${names.slice(0, 3).join(", ")}` : " — baixe um com: ollama pull llama3.1"}` };
    } catch {
      return { ok: false, detail: `Ollama fora do ar em ${host} — instale em ollama.com e rode: ollama serve` };
    }
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const host = process.env.OLLAMA_HOST ?? "http://localhost:11434";
    const model = input.model ?? process.env.OLLAMA_MODEL ?? "llama3.1";
    const started = Date.now();
    const abort = new AbortController();
    input.onChild?.(() => abort.abort());
    const res = await fetch(`${host}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: input.prompt }], stream: false }),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(input.timeoutMs ?? STEP_TIMEOUT_MS)]),
    });
    if (!res.ok) {
      return { text: `Ollama respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`, exitCode: 1, durationMs: Date.now() - started, costUsd: 0 };
    }
    const data = (await res.json()) as { message?: { content?: string; thinking?: string } };
    return { text: data.message?.content ?? "", thinking: data.message?.thinking || undefined, exitCode: 0, durationMs: Date.now() - started, costUsd: 0 };
  },
};

export const PROVIDERS: Record<string, Provider> = {
  [claudeCodeProvider.id]: claudeCodeProvider,
  [codexProvider.id]: codexProvider,
  [openRouterProvider.id]: openRouterProvider,
  [ollamaProvider.id]: ollamaProvider,
  [fakeProvider.id]: fakeProvider,
};

export function getProvider(id: string): Provider {
  const provider = PROVIDERS[id];
  if (!provider) throw new Error(`Provider desconhecido: "${id}". Disponíveis: ${Object.keys(PROVIDERS).join(", ")}.`);
  return provider;
}
