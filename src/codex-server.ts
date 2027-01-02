import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { agentEnv } from "./secrets.js";

interface Reply {
  id?: number;
  result?: unknown;
  error?: { message?: string };
}

const HELLO = 1;
const QUESTION = 2;

function replyOf(line: string): Reply {
  try {
    return JSON.parse(line) as Reply;
  } catch {
    return {};
  }
}

export function askCodex(method: string, timeoutMs: number, params?: object): Promise<unknown> {
  const child = spawn("codex", ["app-server"], { stdio: ["pipe", "pipe", "ignore"], env: agentEnv() });
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const answer = new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("o Codex não respondeu a tempo")), timeoutMs);
    child.stdin.on("error", reject);
    child.on("error", reject);
    child.on("close", () => (clearTimeout(timer), reject(new Error("o Codex fechou sem responder"))));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const { id, result, error } = replyOf(line);
      if (error) return reject(new Error(error.message ?? "o Codex recusou a pergunta"));
      if (id === HELLO) {
        send({ method: "initialized" });
        send({ id: QUESTION, method, params });
      }
      if (id === QUESTION) resolve(result);
    });
    send({ id: HELLO, method: "initialize", params: { clientInfo: { name: "gaqno-harness", version: "1" } } });
  });
  return answer.finally(() => child.kill());
}
