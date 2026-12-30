import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseCpuTicks, parseVmHwmKb } from "./sysinfo.js";
import type { Provider, ProviderRunInput, ProviderRunResult } from "./types.js";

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
function spawnCapture(cmd: string, args: string[], cwd: string, timeoutMs = 1_800_000): Promise<CaptureResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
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
    child.stdout.on("data", (d) => (stdout += d));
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

/** Claude Code via o CLI `claude -p` com saída JSON (traz custo e uso). */
export const claudeCodeProvider: Provider = {
  id: "claude-code",
  async available() {
    const ok = await which("claude");
    return { ok, detail: ok ? "CLI claude no PATH" : "CLI claude não encontrado no PATH" };
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const started = Date.now();
    const args = ["-p", input.prompt, "--output-format", "json"];
    if (input.model) args.push("--model", input.model);
    const { stdout, stderr, code, cpuMs, peakMemMb } = await spawnCapture("claude", args, input.cwd, input.timeoutMs);
    let text = stdout.trim();
    let costUsd: number | undefined;
    let tokensUsed: number | undefined;
    try {
      const parsed = JSON.parse(stdout) as { result?: string; total_cost_usd?: number; usage?: { input_tokens?: number; output_tokens?: number } };
      if (parsed.result) text = parsed.result;
      if (typeof parsed.total_cost_usd === "number") costUsd = parsed.total_cost_usd;
      if (parsed.usage) tokensUsed = (parsed.usage.input_tokens ?? 0) + (parsed.usage.output_tokens ?? 0);
    } catch {
      // saída não-JSON: usa o stdout cru
    }
    if (code !== 0 && stderr) text = `${text}\n[stderr] ${stderr.trim()}`.trim();
    return { text, exitCode: code, durationMs: Date.now() - started, costUsd, tokensUsed, cpuMs, peakMemMb };
  },
};

/** Codex via o CLI `codex exec`. */
export const codexProvider: Provider = {
  id: "codex",
  async available() {
    const ok = await which("codex");
    return { ok, detail: ok ? "CLI codex no PATH" : "CLI codex não encontrado no PATH" };
  },
  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const started = Date.now();
    const args = ["exec", input.prompt];
    if (input.model) args.push("--model", input.model);
    const { stdout, stderr, code, cpuMs, peakMemMb } = await spawnCapture("codex", args, input.cwd, input.timeoutMs);
    const text = (stdout.trim() || stderr.trim());
    return { text, exitCode: code, durationMs: Date.now() - started, cpuMs, peakMemMb };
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
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: input.prompt }], usage: { include: true } }),
    });
    if (!res.ok) {
      const body = await res.text();
      return { text: `OpenRouter respondeu ${res.status}: ${body.slice(0, 500)}`, exitCode: 1, durationMs: Date.now() - started };
    }
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number };
    };
    return {
      text: data.choices?.[0]?.message?.content ?? "",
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
    const res = await fetch(`${host}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: input.prompt }], stream: false }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 1_800_000),
    });
    if (!res.ok) {
      return { text: `Ollama respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`, exitCode: 1, durationMs: Date.now() - started, costUsd: 0 };
    }
    const data = (await res.json()) as { message?: { content?: string } };
    return { text: data.message?.content ?? "", exitCode: 0, durationMs: Date.now() - started, costUsd: 0 };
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
