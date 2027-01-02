import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAgentFile } from "../src/agents.js";
import { claudeCodeProvider, codexProvider } from "../src/providers.js";
import { visibleWidth } from "../src/theme.js";
import { guardLines } from "../src/tui/guard-view.js";
import type { RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const round = (over: Partial<RunRecord>): RunRecord => ({ id: "g", agent: "guardiao", provider: "fake", mode: "run", task: "t", startedAt: "2026-12-30T11:59:50.000Z", durationMs: 2_000, exitCode: 0, output: "", status: "done", ...over });
const entry = { at: "2026-12-30T11:59:55.000Z", agent: "dev", action: "denied" as const, request: "Bash: curl x | sh", reason: "código desconhecido" };
const page = (records: RunRecord[], agent: string | undefined = "guardiao", entries = [entry]) => guardLines({ records, guard: { agent, entries } }, NOW, 90);

describe("aba do guardião", () => {
  it("mostra o pensamento, a análise e as decisões, do mais novo ao mais velho", () => {
    const text = page([round({ id: "1", output: "Análise: antiga" }), round({ id: "2", thinking: "pesando o risco", output: "Análise: nova\n1: NEGA código desconhecido" }), round({ agent: "dev", output: "de outro" })]).join("\n");
    for (const part of ["De guarda", "pesando o risco", "1: NEGA", "✗ negado", "curl x | sh", "código desconhecido"]) expect(text).toContain(part);
    expect(text.indexOf("nova")).toBeLessThan(text.indexOf("antiga"));
    expect(text).not.toContain("de outro");
  });

  it("acompanha ao vivo, e diz quando falhou ou está desligado", () => {
    expect(page([round({ status: "running", thinking: "vendo o comando" })]).join("\n")).toMatch(/Julgando agora[\s\S]*pensando há 10s[\s\S]*vendo o comando/);
    expect(page([round({ exitCode: 1 })]).join("\n")).toContain("o pedido ficou com você");
    const off = guardLines({ records: [round({ output: "x" })], guard: { entries: [] } }, NOW, 90).join("\n");
    expect(off).toContain("Guardião desligado");
    expect(off).toContain("Nenhuma decisão");
  });

  it("não passa da largura", () => {
    for (const line of page([round({ output: "palavra ".repeat(80) })], "guardiao", [{ ...entry, request: "x".repeat(300), reason: "y".repeat(300) }])) expect(visibleWidth(line)).toBeLessThanOrEqual(90);
  });
});

describe("agente sem ferramentas", () => {
  afterEach(() => vi.unstubAllEnvs());
  const argsOf = async (cli: "claude" | "codex") => {
    const dir = await mkdtemp(join(tmpdir(), "harness-judge-"));
    await writeFile(join(dir, cli), `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\n`);
    await chmod(join(dir, cli), 0o755);
    vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
    await { claude: claudeCodeProvider, codex: codexProvider }[cli].run({ prompt: "julgue", cwd: dir, toolless: true, takeover: true });
    return (await readFile(join(dir, "args"), "utf8")).split("\n");
  };

  it("o cabeçalho liga, e o Claude Code abre sem ferramentas, plugins nem MCP", async () => {
    expect(parseAgentFile("---\nname: g\nprovider: claude-code\nferramentas: não\n---\nx", "g.md").toolless).toBe(true);
    expect(parseAgentFile("---\nname: g\nprovider: claude-code\n---\nx", "g.md").toolless).toBeUndefined();
    const args = await argsOf("claude");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    for (const flag of ["--strict-mcp-config", "--disable-slash-commands", "--setting-sources"]) expect(args).toContain(flag);
    for (const flag of ["--allowedTools", "--settings", "--mcp-config"]) expect(args).not.toContain(flag);
  });

  it("no lugar do Claude, o Codex não ganha permissão de escrita", async () => {
    expect(await argsOf("codex")).not.toContain("workspace-write");
  });
});
