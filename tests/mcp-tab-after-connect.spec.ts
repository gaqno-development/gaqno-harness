import { mkdtempSync, rmSync } from "node:fs";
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
  let dirs: string[];
  const tempDir = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  };
  beforeEach(() => {
    screens.length = 0;
    dirs = [];
    setColorEnabled(true);
    process.env.HOME = tempDir("home-");
    keys = new PassThrough();
    Object.defineProperty(process, "stdin", { value: keys, configurable: true });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });
  afterEach(() => {
    Object.defineProperty(process, "stdin", realStdin);
    process.env.HOME = realHome;
    setColorEnabled(realColor);
    vi.restoreAllMocks();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const press = async (...seqs: string[]) => {
    for (const seq of seqs) {
      keys.write(seq);
      await new Promise((r) => setTimeout(r, 30));
    }
  };

  const startTui = async (opts: { fixKey: boolean; failAfterMs?: number }) => {
    const harnessDir = tempDir("harness-");
    const declare = (key: string) => saveServer("acme", { command: process.execPath, args: [resolve("tests/fixtures/one-tool-mcp.mjs")], env: { FAKE_KEY: key, FAKE_FAIL_AFTER_MS: String(opts.failAfterMs ?? 0) } });
    await declare("errada");
    const pool = new McpPool(await discoverMcp({ harnessDir }));
    const seen = { tested: "", measures: 0, finished: 0 };
    const tui = runTui(async () => ({ records: [], commits: [] }), {
      loadMcp: async (onUpdate) => {
        seen.measures++;
        pool.replace(await discoverMcp({ harnessDir }));
        const all = await probeAll(await serversInUse(pool.defs), onUpdate, undefined, pool);
        seen.finished++;
        return all;
      },
      onCommand: async () => ({
        interactive: true,
        run: async () => {
          if (opts.fixKey) await declare("certo");
          const acme = (await mcpConnections(harnessDir)).find((c) => c.id === "mcp:acme")!;
          seen.tested = await acme.test!().catch((err: Error) => `falhou: ${err.message}`);
          pool.replace(await discoverMcp({ harnessDir }));
          return "comando interativo concluído — de volta ao board";
        },
      }),
    });
    const close = async () => {
      await press("\u0003");
      await tui;
      pool.close();
    };
    await until(() => screens.length > 0, "a primeira tela");
    await press(SHIFT_TAB);
    return { seen, close };
  };

  const connectAndReturn = async (seen: { tested: string }) => {
    await press("\t", ..."/connect", "\r");
    await until(() => seen.tested !== "", "o teste de conexão");
    await press("q", SHIFT_TAB);
  };

  it("o servidor que passou no teste aparece conectado, sem reiniciar a TUI", async () => {
    const { seen, close } = await startTui({ fixKey: true });
    await until(() => acmeLine().includes("✗ falhou"), "acme falhando na primeira medida");
    const before = mcpScreen();
    await connectAndReturn(seen);
    await until(() => acmeLine().includes("✓ conectado"), `acme conectado; a aba mostra: ${acmeLine()}`).finally(close);
    expect(seen.tested).toMatch(/^respondeu com 1 ferramenta\(s\) em \d+\.\ds$/);
    expect(before).toContain("0 de 1 conectados");
    expect(mcpScreen()).toContain("1 de 1 conectados");
    expect(paintedAcme()).toContain(ok(mcpStateLabel("ok").padEnd(20)));
    expect(acmeLine()).toMatch(/✓ conectado\s+acme\s+1 ferramentas · \d+\.\ds/);
  }, 30_000);

  it("a medida lenta que ainda verificava quando o /connect abriu não pinta falha por cima da medida nova", async () => {
    const { seen, close } = await startTui({ fixKey: true, failAfterMs: 3000 });
    await until(() => acmeLine().includes("verificando"), "acme verificando na primeira medida");
    await connectAndReturn(seen);
    try {
      await until(() => acmeLine().includes("✓ conectado"), "acme conectado");
      await until(() => seen.finished === 2, "a medida antiga terminar");
    } finally {
      await close();
    }
    expect(seen.tested).toMatch(/^respondeu com 1 ferramenta\(s\) em \d+\.\ds$/);
    expect(seen.measures).toBe(2);
    expect(mcpScreen()).toContain("1 de 1 conectados");
    expect(acmeLine()).toMatch(/✓ conectado\s+acme\s+1 ferramentas · \d+\.\ds/);
  }, 30_000);

  it("o servidor que falhou no teste continua sem verde depois da medida nova", async () => {
    const { seen, close } = await startTui({ fixKey: false });
    await until(() => acmeLine().includes("✗ falhou"), "acme falhando na primeira medida");
    await connectAndReturn(seen);
    await until(() => seen.finished === 2 && acmeLine().includes("✗ falhou"), `a segunda medida com acme falhando; a aba mostra: ${acmeLine()}`).finally(close);
    expect(seen.tested).toMatch(/^falhou: /);
    expect(mcpScreen()).toContain("0 de 1 conectados");
    expect(acmeLine()).not.toContain("conectado");
    expect(paintedAcme()).not.toContain("38;5;42");
  }, 30_000);
});
