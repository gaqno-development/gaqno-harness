// Dublê do CLI claude para teste e smoke: fala o protocolo stream-json com
// dados sintéticos. A primeira mensagem escolhe o cenário (CENARIO=...).
// FAKE_CLAUDE_LOG recebe pid, argumentos e tudo que chegou por stdin.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const log = (o) => process.env.FAKE_CLAUDE_LOG && appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ pid: process.pid, ...o }) + "\n");
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const result = (text) => out({ type: "result", subtype: "success", result: text, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 } });
const ask = (id, tool_name, input) =>
  out({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name, display_name: tool_name, input, description: "pedido sintético", tool_use_id: `t-${id}` } });

log({ event: "start", args });
process.on("SIGTERM", () => {
  log({ event: "sigterm" });
  if (!process.env.FAKE_CLAUDE_TEIMOSO) process.exit(143);
});

if (!args.includes("--input-format")) {
  // Conversa do Maestro: responde despachando dois agentes ao mesmo tempo.
  result("Vou despachar os dois.\n[[dispatch: agente=dev, epico=DEMO-1, tarefa=CENARIO=bash rodar os testes]]\n[[dispatch: agente=gerente, epico=DEMO-2, tarefa=CENARIO=write escrever a nota]]");
} else {
  let scenario;
  let waiting = 0;
  createInterface({ input: process.stdin })
    .on("line", (line) => {
      const msg = JSON.parse(line);
      log({ event: "stdin", msg });
      if (msg.type === "user") {
        const text = msg.message.content;
        if (scenario) {
          if (scenario === "tardia") setTimeout(() => (out({ type: "assistant", message: { content: [] } }), result(`segundo turno: ${text}`)), 60);
          return;
        }
        scenario = /CENARIO=(\w+)/.exec(text)?.[1] ?? "simples";
        out({ type: "system", subtype: "init" });
        if (scenario === "bash") (waiting++, ask("r1", "Bash", { command: "npm test -- --run && echo 'verificação ção'", description: "Rodar a suíte" }));
        else if (scenario === "write") (waiting++, ask("r1", "Write", { file_path: "/tmp/demo/nota.md", content: "linha 1\nlinha 2" }));
        else if (scenario === "tardia") setTimeout(() => result("primeiro turno"), 80);
        else result("pronto");
        return;
      }
      if (msg.type === "control_response" && --waiting === 0) result(`decisão: ${msg.response.response?.behavior ?? msg.response.subtype}`);
    })
    .on("close", () => {
      log({ event: "stdin-fechado" });
      if (!process.env.FAKE_CLAUDE_TEIMOSO) process.exit(0);
    });
  if (process.env.FAKE_CLAUDE_TEIMOSO) setInterval(() => {}, 1000);
}
