import { getProvider } from "../providers.js";

const TEST_TIMEOUT_MS = 90_000;
const PROMPT = "Teste de conexão. Responda só com a palavra: ok";

export async function testProvider(id: string): Promise<string> {
  const noTools = { only: true, open: () => { throw new Error("o teste de conexão não usa ferramentas"); } };
  const result = await getProvider(id).run({ prompt: PROMPT, cwd: process.cwd(), timeoutMs: TEST_TIMEOUT_MS, mcp: noTools });
  const answer = result.text.trim();
  if (result.exitCode !== 0 || !answer) throw new Error(answer.split("\n").filter(Boolean).at(-1) ?? "não respondeu");
  return `respondeu em ${(result.durationMs / 1000).toFixed(1)}s`;
}
