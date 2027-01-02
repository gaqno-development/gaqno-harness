import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { missingEssentials } from "../src/connections/catalog.js";
import { pickProvider } from "../src/failover.js";
import { opencodeConfig } from "../src/mcp.js";
import { antigravityProvider, claudeCodeProvider, codexProvider, opencodeProvider, PROVIDERS } from "../src/providers.js";
import { saysNoQuota } from "../src/retry.js";
import { antigravityParser, opencodeParser, type TranscriptEvent } from "../src/transcript.js";
import type { ProviderRunInput, RunRecord } from "../src/types.js";

const jsonl = (...events: object[]) => events.map((e) => JSON.stringify(e)).join("\n");
const oc = (type: string, part: object) => ({ type, sessionID: "ses_1", part });
const OPENCODE = jsonl(
  oc("step_start", { type: "step-start" }),
  oc("reasoning", { messageID: "m1", text: "penso" }),
  oc("text", { messageID: "m1", text: "vou criar" }),
  oc("tool_use", { id: "c1", tool: "write", state: { status: "completed", input: { path: "ola.txt" }, output: "Created", metadata: { metadata: { truncated: false } } } }),
  oc("tool_use", { id: "c2", tool: "shell", state: { status: "completed", input: { command: "false" }, output: "", metadata: { metadata: { exit: 1 } } } }),
  oc("tool_use", { id: "c3", tool: "execute", state: { status: "completed", input: { code: "x" }, output: "ok", metadata: { metadata: { toolCalls: [{ tool: "harness.jira_get" }] } } } }),
  oc("step_finish", { cost: 0.01, tokens: { input: 100, output: 10, reasoning: 5 } }),
  oc("text", { messageID: "m2", text: "pron" }),
  oc("text", { messageID: "m2", text: "to" }),
  oc("step_finish", { cost: 0.02, tokens: { input: 50, output: 5, reasoning: 0 } }),
);
const step = (o: object) => ({ event: "step_update", step_update: { conversation_id: "conv-1", ...o } });
const AGY = jsonl(
  { event: "init", conversation_id: "conv-1", init: { cwd: "/x", tools: [], permission_mode: "auto" } },
  step({ step_index: 4, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "echo oi" } } }),
  step({ step_index: 4, state: "DONE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "echo oi" }, output: "oi\r\n" } }),
  step({ step_index: 5, state: "ACTIVE", step_type: "agent_response", text_delta: "pron" }),
  step({ step_index: 5, state: "DONE", step_type: "agent_response", text_delta: "to" }),
  { event: "result", result: { conversation_id: "conv-1", status: "SUCCESS", response: "pronto\n", usage: { total_tokens: 123 } } },
);
const read = (parser: ReturnType<typeof opencodeParser>, text: string) => {
  const events: TranscriptEvent[] = text.split("\n").flatMap((l) => parser.push(l));
  return { events, snap: parser.snapshot() };
};

describe("leitura do que cada CLI conta", () => {
  it("OpenCode: resposta final, sessão, custo somado e ferramentas", () => {
    const { events, snap } = read(opencodeParser(), OPENCODE);
    expect(snap).toMatchObject({ text: "pronto", thinking: "penso", sessionId: "ses_1", tokensUsed: 170, activity: "execute: harness.jira_get" });
    expect(snap.costUsd).toBeCloseTo(0.03);
    expect(events.filter((e) => e.t === "tool").map((e) => e.t === "tool" && e.summary)).toEqual(["Write: ola.txt", "Bash: false", "execute: harness.jira_get"]);
    expect(events.filter((e) => e.t === "result" && e.error)).toHaveLength(1);
  });
  it("OpenCode: o erro vira a resposta, e login recusado passa a vez", () => {
    const { snap } = read(opencodeParser(), jsonl({ type: "error", sessionID: "s", error: { type: "provider.auth", message: "User not found.", status: 401 } }));
    expect(snap.text).toBe("provider.auth: User not found.");
    expect(saysNoQuota(snap.text)).toBe(true);
    expect(saysNoQuota("provider.no-route: Model unavailable: x")).toBe(false);
  });
  it("Antigravity: texto em pedaços, ferramenta uma vez só e a conversa para retomar", () => {
    const { events, snap } = read(antigravityParser(), AGY);
    expect(snap).toMatchObject({ text: "pronto", sessionId: "conv-1", tokensUsed: 123, activity: "Bash: echo oi" });
    expect(events.map((e) => e.t)).toEqual(["tool", "result", "text"]);
    expect(read(antigravityParser(), jsonl({ event: "result", result: { status: "ERROR", response: "", error: "modelo desconhecido" } })).snap.text).toBe("modelo desconhecido");
  });
  it.each(["You have exhausted your model quota.", "quota exceeded", "RESOURCE_EXHAUSTED", "authentication required", "Insufficient credits"])("%s: outro provedor assume", (text) => expect(saysNoQuota(text)).toBe(true));
});

describe("o que cada CLI recebe", () => {
  const path = process.env.PATH;
  afterEach(() => void ((process.env.PATH = path), vi.unstubAllEnvs()));
  const fakeCli = (name: string, out: string, code = 0, err = "") => {
    const dir = mkdtempSync(join(tmpdir(), "cli-"));
    writeFileSync(join(dir, "saida"), out);
    writeFileSync(join(dir, name), `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\nprintf '%s' "$OPENCODE_CONFIG_CONTENT" > "${dir}/config"\ncat "${dir}/saida"\nprintf '%s' "${err}" >&2\nexit ${code}\n`);
    chmodSync(join(dir, name), 0o755);
    process.env.PATH = `${dir}:${path}`;
    return { dir, args: () => readFileSync(join(dir, "args"), "utf8").trim().split("\n"), config: () => JSON.parse(readFileSync(join(dir, "config"), "utf8")) };
  };
  const input = (dir: string, more: Partial<ProviderRunInput> = {}): ProviderRunInput => ({ prompt: "- faça", cwd: dir, ...more });

  it("OpenCode: servidor próprio, modelo do ambiente e retomada; o modelo do agente vence", async () => {
    const cli = fakeCli("opencode", OPENCODE);
    vi.stubEnv("HARNESS_OPENCODE_MODEL", "a/b");
    expect(await opencodeProvider.run(input(cli.dir, { resume: "ses_1" }))).toMatchObject({ text: "pronto", exitCode: 0, sessionId: "ses_1" });
    expect(cli.args().join(" ")).toBe("run --standalone --auto --thinking --format json --model a/b --session ses_1  - faça");
    await opencodeProvider.run(input(cli.dir, { model: "c/d" }));
    expect(cli.args()).toContain("c/d");
  });
  it("Antigravity: modo auto, nunca a permissão total; ferramenta recusada aparece na resposta", async () => {
    const cli = fakeCli("agy", AGY, 0, "tool run_command denied");
    const result = await antigravityProvider.run(input(cli.dir, { resume: "conv-1" }));
    expect(result.text).toBe("pronto\n[stderr] tool run_command denied");
    expect(cli.args().join(" ")).toMatch(/^-p {2}- faça --output-format stream-json --mode auto .*--conversation conv-1$|^-p {2}- faça --output-format stream-json --mode auto --conversation conv-1$/);
    expect(cli.args()).not.toContain("--dangerously-skip-permissions");
  });
  it("só o portão: a recusa vem antes da liberação, porque vale a última regra", () => {
    const gateway = { command: "node", args: ["cli.js", "gw"], vars: [] };
    const config = JSON.parse(opencodeConfig({ gateway, only: true }));
    expect(config.permissions.map((p: { action: string; effect: string }) => `${p.action} ${p.effect}`)).toEqual(["*_* deny", "external_directory allow", "harness_* allow"]);
    expect(config.mcp.servers.harness.command).toEqual(["node", "cli.js", "gw"]);
    expect(JSON.parse(opencodeConfig({ only: true })).permissions).toHaveLength(2);
    expect(JSON.parse(opencodeConfig())).toEqual({});
  });
});

it("os dois assumem quando a cota acaba, na ordem, e contam como IA conectada", async () => {
  const ready = (id: string) => ({ ...PROVIDERS[id], available: async () => ({ ok: true, detail: "" }) });
  const now = Date.parse("2026-12-30T12:00:00.000Z");
  const out = (provider: string): RunRecord => ({ id: provider, agent: "dev", provider, mode: "dispatch", task: "t", startedAt: new Date(now - 60_000).toISOString(), durationMs: 1, exitCode: 1, output: "You've hit your usage limit" });
  const providers = Object.keys(PROVIDERS).map(ready);
  const pick = (...without: string[]) => pickProvider(claudeCodeProvider, { providers, records: without.map(out), now }).then((p) => p?.id);
  expect(await pick("claude-code", "codex")).toBe("opencode");
  expect(await pick("claude-code", "codex", "opencode")).toBe("antigravity");
  for (const id of ["opencode", "antigravity"]) expect(missingEssentials([{ connection: { id, label: id, group: "agent" }, health: { state: "ok", detail: "" } }])).toEqual(["o quadro"]);
});

it("Codex aceita uma pasta de trabalho que não é repositório", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codex-"));
  writeFileSync(join(dir, "codex"), '#!/bin/sh\necho "$@" > "$0.args"\n');
  chmodSync(join(dir, "codex"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  await codexProvider.run({ prompt: "oi", cwd: dir });
  expect(readFileSync(join(dir, "codex.args"), "utf8")).toContain("exec --skip-git-repo-check");
});

it("nenhum argumento do Codex se repete, nem ao assumir no lugar de outro provedor nem ao retomar", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codex-"));
  writeFileSync(join(dir, "codex"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$0.args"\n');
  chmodSync(join(dir, "codex"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  for (const resume of [undefined, "sessao"]) {
    await codexProvider.run({ prompt: "oi", cwd: dir, takeover: true, model: "m", effort: "high", resume });
    const flags = readFileSync(join(dir, "codex.args"), "utf8").split("\n").filter((arg) => arg.startsWith("--") && arg !== "--");
    expect(flags).toContain("--sandbox");
    expect(flags).toEqual([...new Set(flags)]);
  }
  const argsWith = async (reach?: { network: boolean; folders: string[] }) => {
    await codexProvider.run({ prompt: "oi", cwd: dir, takeover: true, reach });
    return readFileSync(join(dir, "codex.args"), "utf8").split("\n").join(" ");
  };
  expect(await argsWith()).not.toMatch(/network_access|add-dir/);
  expect(await argsWith({ network: true, folders: ["/dados"] })).toContain("--add-dir /dados -c sandbox_workspace_write.network_access=true");
});
