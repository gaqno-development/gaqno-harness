import { visibleWidth } from "../src/theme.js";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentRows } from "../src/agent-rows.js";
import { parseAgentFile } from "../src/agents.js";
import { askMaestro } from "../src/maestro.js";
import { nextEffort, nextModel, parseChoice, saveChoice, withChoice } from "../src/model-choice.js";
import { claudeCodeProvider, codexProvider } from "../src/providers.js";
import { isStale } from "../src/stale-conversation.js";
import { applyKey, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";
import { continueRun } from "../src/tui/session-data.js";
import type { AgentDef, Provider, ProviderRunInput, RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const FILE = "---\nname: dev\nprovider: claude-code\nmodel: opus\nskills: time\n---\nVocê é o dev.\nmodel: isto é texto\n";
const agent = (name: string, over: Partial<AgentDef> = {}): AgentDef => ({ name, provider: "claude-code", skills: [], prompt: "", file: `/a/${name}.md`, ...over });
const run = (over: Partial<RunRecord>): RunRecord => ({ id: "a", agent: "dev", provider: "claude-code", mode: "run", task: "t", startedAt: "2026-12-30T11:50:00.000Z", durationMs: 1_000, exitCode: 0, output: "feito", sessionId: "s-a", ...over });

describe("modelo e esforço no arquivo do agente", () => {
  it("troca só o frontmatter, e o parser lê de volta", () => {
    const changed = withChoice(FILE, { model: "sonnet", effort: "high" });
    expect(parseAgentFile(changed, "f")).toMatchObject({ model: "sonnet", effort: "high", skills: ["time"] });
    expect(changed).toContain("model: isto é texto");
    expect(withChoice(withChoice(FILE, {}), { model: "opus" })).toBe(FILE);
  });
  it("troca o provedor mesmo com espaço antes dos dois-pontos, e o modelo entra logo depois", () => {
    const changed = withChoice("---\nname: dev\nprovider : codex\nskills: time\n---\nVocê é o dev.\n", { model: "opus" }, "claude-code");
    expect(changed).toBe("---\nname: dev\nprovider: claude-code\nmodel: opus\nskills: time\n---\nVocê é o dev.\n");
    expect(changed).not.toMatch(/provider\s+:\s*codex/);
  });
  it("sem frontmatter recusa, e o arquivo fica como estava", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "harness-model-")), "a.md");
    await writeFile(file, "texto solto");
    await expect(saveChoice(file, { model: "opus" })).rejects.toThrow(/frontmatter/);
    expect(await readFile(file, "utf8")).toBe("texto solto");
  });
  it("o comando aceita padrão, mantém o esforço e recusa o que não existe", () => {
    expect(parseChoice("claude-code", { model: "opus", effort: "high" }, ["sonnet"])).toEqual({ model: "sonnet", effort: "high" });
    expect(parseChoice("claude-code", { model: "opus", effort: "high" }, ["padrao", "padrao"])).toEqual({ model: undefined, effort: undefined });
    expect(() => parseChoice("claude-code", {}, ["opus", "muito"])).toThrow(/não existe/);
    expect(() => parseChoice("codex", {}, ["--help"])).toThrow(/não é nome de modelo/);
    expect(() => parseChoice("ollama", {}, ["llama3.1", "high"])).toThrow(/não aceita/);
  });
  it("a roda passa por todos e volta ao padrão", () => {
    const seen: (string | undefined)[] = [];
    let choice = {};
    for (let i = 0; i < 5; i++) seen.push((choice = nextModel(["opus", "sonnet", "haiku", "fable"], choice)!) && (choice as { model?: string }).model);
    expect(seen).toEqual(["opus", "sonnet", "haiku", "fable", undefined]);
    expect(nextEffort("codex", { effort: "max" })).toEqual({ effort: undefined });
  });
});

describe("modelo e esforço na chamada", () => {
  const path = process.env.PATH;
  afterEach(() => {
    process.env.PATH = path;
    delete process.env.HARNESS_CLAUDE_SKIP_PLUGINS;
  });
  const argsOf = async (cli: string, provider: Provider, input: Partial<ProviderRunInput>) => {
    const dir = await mkdtemp(join(tmpdir(), "harness-cli-"));
    await writeFile(join(dir, cli), `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\n`);
    await chmod(join(dir, cli), 0o755);
    process.env.PATH = `${dir}:${path}`;
    await provider.run({ prompt: "oi", cwd: dir, ...input });
    return (await readFile(join(dir, "args"), "utf8")).split("\n");
  };
  it("Claude Code recebe o esforço e os plugins desligados; sem escolha, nenhum dos dois", async () => {
    process.env.HARNESS_CLAUDE_SKIP_PLUGINS = "x@y, z@w";
    const args = await argsOf("claude", claudeCodeProvider, { model: "sonnet", effort: "high" });
    expect(args[args.indexOf("--effort") + 1]).toBe("high");
    expect(JSON.parse(args[args.indexOf("--settings") + 1])).toMatchObject({ enabledPlugins: { "x@y": false, "z@w": false }, hooks: { PreToolUse: [{}] } });
    delete process.env.HARNESS_CLAUDE_SKIP_PLUGINS;
    const plain = await argsOf("claude", claudeCodeProvider, {});
    expect(plain).not.toContain("--effort");
    expect(JSON.parse(plain[plain.indexOf("--settings") + 1])).not.toHaveProperty("enabledPlugins");
  });
  it("Codex recebe o esforço antes do resume", async () => {
    const args = await argsOf("codex", codexProvider, { effort: "low", resume: "s1" });
    expect(args.indexOf("--effort")).toBeGreaterThan(0);
    expect(args.indexOf("--effort")).toBeLessThan(args.indexOf("resume"));
  });
  it("o Maestro usa o modelo do arquivo dele", async () => {
    const seen: ProviderRunInput[] = [];
    const provider: Provider = { id: "p", available: async () => ({ ok: true, detail: "" }), run: async (i) => (seen.push(i), { text: "ok", exitCode: 0, durationMs: 1 }) };
    await askMaestro("oi", [], "", { provider, agentPrompt: "", skills: [], model: "sonnet", effort: "low" });
    expect(seen[0]).toMatchObject({ model: "sonnet", effort: "low" });
  });
});

describe("conversa que saiu do cache", () => {
  it("vence uma hora depois do fim, e só no Claude Code", () => {
    expect(isStale(run({}), NOW)).toBe(false);
    expect(isStale(run({ startedAt: "2026-12-30T10:00:00.000Z" }), NOW)).toBe(true);
    expect(isStale(run({ startedAt: "2026-12-30T10:00:00.000Z", durationMs: 90 * 60_000 }), NOW)).toBe(false);
    expect(isStale(run({ startedAt: "2026-12-30T10:00:00.000Z", provider: "codex" }), NOW)).toBe(false);
  });
  const resume = async (restart: boolean) => {
    const dir = await mkdtemp(join(tmpdir(), "harness-stale-"));
    await writeFile(join(dir, "a.json"), JSON.stringify(run({ task: "ordem original", output: "despachei o dev", model: "opus" })));
    const seen: ProviderRunInput[] = [];
    const provider: Provider = { id: "claude-code", resumable: true, available: async () => ({ ok: true, detail: "" }), run: async (i) => (seen.push(i), { text: "ok", exitCode: 0, durationMs: 1, sessionId: "s-b" }) };
    const record = await new Promise<RunRecord>((onDone, onFail) => void continueRun(dir, "a", "o dev terminou", { getProvider: () => provider, pick: async () => ({ provider, takeover: false, model: "sonnet", effort: "high" }), brief: async (_, text) => `PAPEL\n${text}`, restart: () => restart, onDone, onFail }).catch(onFail));
    return { input: seen[0], record };
  };
  it("recomeça com papel, resumo e o modelo de agora, na mesma corrente de conversas", async () => {
    const { input, record } = await resume(true);
    expect(input.resume).toBeUndefined();
    expect(input).toMatchObject({ model: "sonnet", effort: "high" });
    for (const part of ["PAPEL", "ordem original", "despachei o dev", "o dev terminou"]) expect(input.prompt).toContain(part);
    expect(input.prompt).not.toContain("limite de uso");
    expect(record).toMatchObject({ continues: "a", sessionId: "s-b", effort: "high" });
  });
  it("dentro do prazo, retoma a mesma sessão com o modelo que ela já tinha", async () => {
    const { input } = await resume(false);
    expect(input).toMatchObject({ resume: "s-a", model: "opus" });
    expect(input.prompt).not.toContain("PAPEL");
  });
});

describe("aba Agentes", () => {
  const live = (name: string, epic: string, status: RunRecord["status"] = "running") => run({ id: name + epic, agent: name, epic, status });
  const rows = agentRows([agent("coordenador"), agent("dev", { model: "opus" }), agent("qa", { provider: "ollama" })], [live("coordenador", "E-3"), live("coordenador", "E-1", "done"), live("dev", "E-1"), live("dev", "E-2")]);
  const data: TuiData = { records: [], commits: [], agents: rows };
  const at = (agentSelected: number): TuiState => ({ ...initialTuiState(), view: "agentes", agentSelected });
  const press = (selected: number, key: string) => applyKey(at(selected), key, [], { agents: rows, models: { "claude-code": ["opus", "sonnet"] } });

  it("o coordenador que aguarda o time não aparece como livre", () => {
    const now = rows.map(({ working, awaiting }) => ({ working: working.map((r) => r.epic), awaiting }));
    expect(now).toEqual([{ working: ["E-3"], awaiting: ["E-1"] }, { working: ["E-1", "E-2"], awaiting: [] }, { working: [], awaiting: [] }]);
  });
  it("mostra o modelo de cada um e abre o escolhido", () => {
    const out = renderTui(data, at(1), NOW, 120, 30);
    expect(out).toMatch(/dev .*opus/);
    expect(out).toContain("2 trabalhos: E-1, E-2");
    expect(out).toMatch(/agora +E-1 /);
    expect(out).toMatch(/qa .*livre/);
    expect(out).toContain("3 no time · 2 trabalhando · 1 livres");
  });
  it("em qualquer tela o escolhido fica à vista, sem passar da largura nem da altura", () => {
    const many = agentRows(Array.from({ length: 20 }, (_, i) => agent(`papel-${i}`, { model: "fornecedor/modelo-de-nome-bem-comprido" })), []);
    for (const [width, height] of [[40, 16], [80, 24], [130, 40]]) {
      const lines = renderTui({ ...data, agents: many }, at(17), NOW, width, height).split("\n");
      expect(lines.length).toBeLessThanOrEqual(height);
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      expect(lines.some((line) => /❯ . *papel-17/.test(line))).toBe(true);
    }
  });
  it("m e e pedem a troca do agente escolhido; as setas não passam do fim", () => {
    expect(press(1, "m").modelChoice).toMatchObject({ agent: { name: "dev" }, choice: { model: "sonnet" } });
    expect(press(1, "e").modelChoice).toMatchObject({ choice: { model: "opus", effort: "low" } });
    expect(press(2, "j").state.agentSelected).toBe(2);
    expect(press(0, "k").state.agentSelected).toBe(0);
  });
  it("sem lista curta de modelos, abre o /model na Conversa em vez de trocar", () => {
    const result = press(2, "m");
    expect(result.modelChoice).toBeUndefined();
    expect([result.state.view, result.state.input]).toEqual(["session", "/model qa "]);
    const drafting = { ...at(2), session: { ...initialTuiState().session, draft: "meio escrito" } };
    expect(applyKey(drafting, "m", [], { agents: rows }).state).toMatchObject({ view: "agentes", notice: expect.stringContaining("/model qa") });
  });
});
