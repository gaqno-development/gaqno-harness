import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mcpConnections } from "../src/connections/mcp-servers.js";
import { serversInUse } from "../src/mcp-catalog.js";
import { saveServer } from "../src/mcp-own.js";
import { discoverMcp, mcpStateLabel, McpPool, probeAll } from "../src/mcp.js";
import { colorEnabled, ok, setColorEnabled } from "../src/theme.js";

const screens = vi.hoisted(() => [] as string[]);
vi.mock("../src/tui/render.js", async (original) => {
  const real = await original<typeof import("../src/tui/render.js")>();
  return { ...real, renderTui: (...args: Parameters<typeof real.renderTui>) => (screens.push(real.renderTui(...args)), screens.at(-1)!) };
});
const { runTui } = await import("../src/tui/loop.js");

const SHIFT_TAB = "\u001b[Z";
const realStdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
const realHome = process.env.HOME;
const realColor = colorEnabled();
const stripAnsi = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "");

const until = async (seen: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 300 && !seen(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!seen()) throw new Error(`não apareceu: ${what}`);
};
const lastMcp = (): string => screens.filter((s) => stripAnsi(s).includes("SERVIDORES MCP")).at(-1) ?? "";
const mcpScreen = (): string => stripAnsi(lastMcp());
const acmeLine = (): string => mcpScreen().split("\n").find((l) => l.includes("acme")) ?? "";
const paintedAcme = (): string => lastMcp().split("\n").find((l) => l.includes("acme")) ?? "";

describe("aba MCP depois do teste de conexão do /connect", () => {
  let keys: PassThrough;
  beforeEach(() => {
    screens.length = 0;
    setColorEnabled(true);
    process.env.HOME = mkdtempSync(join(tmpdir(), "home-"));
    keys = new PassThrough();
    Object.defineProperty(process, "stdin", { value: keys, configurable: true });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });
  afterEach(() => {
    Object.defineProperty(process, "stdin", realStdin);
    process.env.HOME = realHome;
    setColorEnabled(realColor);
    vi.restoreAllMocks();
  });

  it("o servidor que passou no teste aparece conectado, sem reiniciar a TUI", async () => {
    const harnessDir = mkdtempSync(join(tmpdir(), "harness-"));
    const ready = join(harnessDir, "pronto");
    await saveServer("acme", { command: process.execPath, args: [resolve("tests/fixtures/one-tool-mcp.mjs")], env: { FAKE_READY_FILE: ready } });
    const pool = new McpPool(await discoverMcp({ harnessDir }));
    const press = async (...seqs: string[]) => {
      for (const seq of seqs) {
        keys.write(seq);
        await new Promise((r) => setTimeout(r, 30));
      }
    };
    let tested = "";
    const tui = runTui(async () => ({ records: [], commits: [] }), {
      loadMcp: async (onUpdate) => {
        pool.replace(await discoverMcp({ harnessDir }));
        return probeAll(await serversInUse(pool.defs), onUpdate, undefined, pool);
      },
      onCommand: async () => ({
        interactive: true,
        run: async () => {
          writeFileSync(ready, "");
          const acme = (await mcpConnections(harnessDir)).find((c) => c.id === "mcp:acme")!;
          tested = await acme.test!();
          pool.replace(await discoverMcp({ harnessDir }));
          return "comando interativo concluído — de volta ao board";
        },
      }),
    });
    await until(() => screens.length > 0, "a primeira tela");
    await press(SHIFT_TAB);
    await until(() => acmeLine().includes("✗ falhou"), "acme falhando na primeira medida");
    const before = mcpScreen();
    await press("\t", ..."/connect", "\r");
    await until(() => tested !== "", "o teste de conexão");
    await press("q", SHIFT_TAB);
    await until(() => acmeLine().includes("✓ conectado"), `acme conectado; a aba mostra: ${acmeLine()}`).finally(async () => {
      await press("\u0003");
      await tui;
      pool.close();
    });
    expect(tested).toMatch(/^respondeu com 1 ferramenta\(s\) em \d+\.\ds$/);
    expect(before).toContain("0 de 1 conectados");
    expect(mcpScreen()).toContain("1 de 1 conectados");
    expect(paintedAcme()).toContain(ok(mcpStateLabel("ok").padEnd(20)));
    expect(acmeLine()).toMatch(/✓ conectado\s+acme\s+1 ferramentas · \d+\.\ds/);
  }, 30_000);
});
