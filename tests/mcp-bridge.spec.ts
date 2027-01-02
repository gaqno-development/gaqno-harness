import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withoutClaudeSession } from "../src/mcp-bridge.js";
import { discoverMcp, probe } from "../src/mcp.js";

const SERVER = `#!${process.execPath}
if (!process.argv.includes("--no-session-id")) { console.error("Error: CLAUDE_CODE_SESSION_ID is missing"); process.exit(1); }
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "tools/list" ? { tools: [{ name: "memory_query" }] } : { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: {} };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`;

describe("a memória registrada para o Claude Code", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("conecta pelo harness, que não tem a sessão dele", async () => {
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", undefined);
    const home = mkdtempSync(join(tmpdir(), "harness-bridge-"));
    const command = join(home, "ai-memory");
    writeFileSync(command, SERVER);
    chmodSync(command, 0o755);
    mkdirSync(join(home, "harness"));
    writeFileSync(join(home, "harness", "mcp.json"), JSON.stringify({ usarClaudeCode: true }));
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { "ai-memory": { command, args: ["mcp-bridge"] } } }));
    const [server] = await discoverMcp({ harnessDir: join(home, "harness"), home, env: {} });
    expect(await probe(server)).toMatchObject({ state: "ok", tools: [{ name: "memory_query" }] });
  });

  it("tira só o que depende da sessão", () => {
    const args = ["--data-dir", "/d", "mcp-bridge", "--agent", "claude-code", "--channel=inbox", "--profile", "core"];
    expect(withoutClaudeSession({ command: "/x/ai-memory", args }).args).toEqual(["--data-dir", "/d", "mcp-bridge", "--profile", "core", "--no-session-id"]);
  });

  it("não toca em quem já roda sem sessão nem em outro servidor", () => {
    for (const server of [{ command: "ai-memory", args: ["mcp-bridge", "--no-session-id"] }, { command: "npx", args: ["mcp-bridge"] }, { command: "ai-memory", args: ["serve"] }, {}]) expect(withoutClaudeSession(server)).toBe(server);
  });
});
