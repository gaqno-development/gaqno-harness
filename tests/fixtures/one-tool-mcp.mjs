import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
if (!existsSync(process.env.FAKE_READY_FILE)) process.exit(3);
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } : m.method === "tools/list" ? { tools: [{ name: "buscar", annotations: { readOnlyHint: true }, inputSchema: { type: "object" } }] } : {};
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n`);
});
