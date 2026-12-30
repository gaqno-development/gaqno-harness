import { spawn } from "node:child_process";
import type { Provider, ProviderRunInput, ProviderRunResult } from "./types.js";

function spawnCapture(cmd: string, args: string[], cwd: string, timeoutMs = 1_800_000): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code: code ?? 1 });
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
    const { stdout, stderr, code } = await spawnCapture("claude", args, input.cwd, input.timeoutMs);
    let text = stdout.trim();
    let costUsd: number | undefined;
    try {
      const parsed = JSON.parse(stdout) as { result?: string; total_cost_usd?: number };
      if (parsed.result) text = parsed.result;
      if (typeof parsed.total_cost_usd === "number") costUsd = parsed.total_cost_usd;
    } catch {
      // saída não-JSON: usa o stdout cru
    }
    if (code !== 0 && stderr) text = `${text}\n[stderr] ${stderr.trim()}`.trim();
    return { text, exitCode: code, durationMs: Date.now() - started, costUsd };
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
    const { stdout, stderr, code } = await spawnCapture("codex", args, input.cwd, input.timeoutMs);
    const text = (stdout.trim() || stderr.trim());
    return { text, exitCode: code, durationMs: Date.now() - started };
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
      usage?: { cost?: number };
    };
    return {
      text: data.choices?.[0]?.message?.content ?? "",
      exitCode: 0,
      durationMs: Date.now() - started,
      costUsd: data.usage?.cost,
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

export const PROVIDERS: Record<string, Provider> = {
  [claudeCodeProvider.id]: claudeCodeProvider,
  [codexProvider.id]: codexProvider,
  [openRouterProvider.id]: openRouterProvider,
  [fakeProvider.id]: fakeProvider,
};

export function getProvider(id: string): Provider {
  const provider = PROVIDERS[id];
  if (!provider) throw new Error(`Provider desconhecido: "${id}". Disponíveis: ${Object.keys(PROVIDERS).join(", ")}.`);
  return provider;
}
