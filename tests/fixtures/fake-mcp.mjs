// Servidor MCP de mentira: fala o protocolo por stdio e imita as três ferramentas de log do Grafana.
import { createInterface } from "node:readline";
if (process.env.FAKE_CRASH) {
  console.error(`recusado com a chave ${process.env.FAKE_TOKEN}`);
  process.exit(3);
}
const ro = { annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } };
const tools = [{ name: "list_datasources", ...ro }, { name: "list_loki_label_values", ...ro }, { name: "query_loki_logs", ...ro }, { name: "senha", description: "devolve a palavra secreta", ...ro }, { name: "apagar", inputSchema: { type: "object" } }];
const entry = (level, msg) => ({ timestamp: "1798682118697767742", line: JSON.stringify({ time: "x", level, msg, client_id: 7 }), labels: { app: "api", namespace: "dev" }, structuredMetadata: { detected_level: level.toLowerCase() } });
const call = ({ name, arguments: a }) => {
  if (name === "list_datasources") return { datasources: [{ uid: "p", type: "prometheus" }, { uid: "L", type: "loki" }] };
  if (name === "list_loki_label_values") return a.labelName === "app" ? [a.matcher ?? "tudo", "api"] : ["dev", "prod"];
  if (name === "query_loki_logs") return { data: a.logql.includes("vazio") ? null : [entry("ERROR", a.logql), entry("INFO", a.datasourceUid + a.startRfc3339)] };
  if (name === "senha") return "ABACAXI-42";
  return "apagado";
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } : m.method === "tools/list" ? (m.params.cursor ? { tools: tools.slice(3) } : { tools: tools.slice(0, 3), nextCursor: "2" }) : m.method === "tools/call" ? { content: [{ type: "text", text: JSON.stringify(call(m.params)) }] } : {};
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n`);
});
