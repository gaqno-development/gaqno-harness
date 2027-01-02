import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { currentOrg } from "./org.js";
import type { RunRecord } from "./types.js";

export type AiMemoryRunner = (args: string[], input?: string) => Promise<{ code: number; stdout: string }>;

function defaultRunner(binary: string): AiMemoryRunner {
  return (args, input) =>
    new Promise((resolve) => {
      try {
        const child = spawn(binary, args, { stdio: ["pipe", "pipe", "pipe"] });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.on("error", () => resolve({ code: 1, stdout: "" }));
        child.on("close", (code) => resolve({ code: code ?? 1, stdout: out }));
        if (input) child.stdin.end(input);
        else child.stdin.end();
      } catch {
        resolve({ code: 1, stdout: "" });
      }
    });
}

export function aiMemoryCandidates(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string[] {
  return [env.AI_MEMORY_BIN, "ai-memory", join(home, ".local", "bin", "ai-memory")].filter((x): x is string => Boolean(x));
}

export async function aiMemoryBinary(): Promise<string | undefined> {
  if (currentOrg()) return undefined;
  for (const binary of aiMemoryCandidates()) if ((await defaultRunner(binary)(["--version"])).code === 0) return binary;
  return undefined;
}

export class AiMemoryClient {
  private readonly run: AiMemoryRunner;

  constructor(runner?: AiMemoryRunner) {
    if (runner) {
      this.run = runner;
      return;
    }
    let resolved: AiMemoryRunner | undefined;
    this.run = async (args, input) => {
      if (resolved) return resolved(args, input);
      const binary = await aiMemoryBinary();
      if (!binary) return { code: 1, stdout: "" };
      resolved = defaultRunner(binary);
      return resolved(args, input);
    };
  }

  async available(): Promise<boolean> {
    try {
      const { code } = await this.run(["status"]);
      return code === 0;
    } catch {
      return false;
    }
  }

  async search(query: string, maxChars = 1200): Promise<string> {
    try {
      const { code, stdout } = await this.run(["search", "--global", query]);
      if (code !== 0) return "";
      return stdout.trim().slice(0, maxChars);
    } catch {
      return "";
    }
  }

  async readPage(path: string): Promise<string> {
    try {
      const { code, stdout } = await this.run(["read-page", "--path", path]);
      return code === 0 ? stdout.trim() : "";
    } catch {
      return "";
    }
  }

  async writePage(path: string, body: string): Promise<boolean> {
    try {
      const { code } = await this.run(["write-page", "--path", path, "--body", body]);
      return code === 0;
    } catch {
      return false;
    }
  }
}

export function epicPageBody(epicKey: string, records: RunRecord[]): string {
  const mine = records.filter((r) => r.epic === epicKey).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const lines = [`# Épico ${epicKey} — entregas do harness`, ""];
  if (!mine.length) lines.push("Nenhum run registrado ainda.");
  for (const r of mine) {
    const when = r.startedAt.slice(0, 16).replace("T", " ");
    const status = r.cancelled ? "cancelado" : r.exitCode === 0 ? "entregue" : "falhou";
    lines.push(`## ${when} · ${r.agent} via ${r.provider} · ${status} (${Math.round(r.durationMs / 1000)}s)`);
    lines.push(`Tarefa: ${r.task}`);
    const last = r.output.trim().split("\n").filter(Boolean).slice(-3).join("\n");
    if (last) lines.push(`Resultado: ${last}`);
    lines.push("");
  }
  return lines.join("\n");
}

export async function memoryContext(client: AiMemoryClient, epicKeys: string[]): Promise<string> {
  const blocks: string[] = [];
  for (const key of [...new Set(epicKeys)].slice(0, 3)) {
    const hit = await client.search(key);
    if (hit) blocks.push(`### ${key}\n${hit}`);
  }
  if (!blocks.length) return "";
  return `\n\nMEMÓRIA (BRAIN · ai-memory — o que a operação já registrou):\n${blocks.join("\n")}`;
}
