import type { McpGateway } from "./mcp.js";
import { resultText } from "./mcp.js";

/** Voltas de ferramenta por run em provider de API, para um modelo confuso não gastar sem fim. */
const MAX_ROUNDS = 20;
const MAX_RESULT = 20_000;

export interface ChatMessage {
  role: string;
  content?: string | null;
  tool_calls?: { id?: string; function: { name: string; arguments: string | Record<string, unknown> } }[];
  [key: string]: unknown;
}

/**
 * Dá ferramentas MCP a um provider que só tem chat (OpenRouter, Ollama):
 * pergunta, executa o que o modelo pediu, devolve o resultado e repete.
 */
export async function chatWithTools(prompt: string, gateway: McpGateway | undefined, ask: (messages: ChatMessage[], tools: object[] | undefined) => Promise<ChatMessage>, onCall: (name: string) => void = () => {}, signal?: AbortSignal): Promise<ChatMessage> {
  const messages: ChatMessage[] = [{ role: "user", content: prompt }];
  const tools = (await gateway?.tools())?.map(({ id, server, tool }) => ({ type: "function", function: { name: id, description: `[${server}] ${tool.description ?? ""}`.slice(0, 1_000), parameters: tool.inputSchema ?? { type: "object", properties: {} } } }));
  if (gateway?.failures.length) messages[0].content += `\n\n[harness] Servidores MCP fora do ar nesta execução: ${gateway.failures.join("; ")}.`;
  for (let round = 0; ; round++) {
    // Na última volta as ferramentas saem: o modelo responde com o que já tem.
    const reply = await ask(messages, tools?.length && round < MAX_ROUNDS ? tools : undefined);
    if (!reply.tool_calls?.length || !gateway || round >= MAX_ROUNDS) return reply;
    messages.push(reply);
    for (const { id, function: fn } of reply.tool_calls) {
      signal?.throwIfAborted();
      onCall(fn.name);
      let content: string;
      try {
        const args = typeof fn.arguments === "string" ? JSON.parse(fn.arguments || "{}") : fn.arguments ?? {};
        content = resultText(await gateway.call(fn.name, args));
      } catch (err) {
        content = `erro: ${(err as Error).message}`;
      }
      messages.push({ role: "tool", ...(id ? { tool_call_id: id } : { tool_name: fn.name }), content: content.length > MAX_RESULT ? `${content.slice(0, MAX_RESULT)}\n… cortado` : content });
    }
  }
}
