import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** HOME, HARNESS_DIR e PATH temporários antes do import: nada lê o ~/.config de verdade. */
let root: string;
let bin: string;
let agentsDir: string;

const AGENT = "---\nname: dev\nprovider: claude-code\nmodel: opus\neffort: high\nskills: time\n---\nVocê é o dev.\n";

async function fakeBin(name: string): Promise<void> {
  await writeFile(join(bin, name), "#!/bin/sh\nexit 0\n");
  await chmod(join(bin, name), 0o755);
}

async function load() {
  vi.resetModules();
  const [{ providersOnPath }, { loadAgents }, { agentRows }, { applyAgentsKey }, { saveChoice }] = await Promise.all([
    import("../src/connections/catalog.js"),
    import("../src/agents.js"),
    import("../src/agent-rows.js"),
    import("../src/tui/agents-view.js"),
    import("../src/model-choice.js"),
  ]);
  const rows = async () => agentRows(await loadAgents(agentsDir), []);
  return { providersOnPath, rows, applyAgentsKey, saveChoice };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "harness-kan16-"));
  bin = join(root, "bin");
  agentsDir = join(root, "harness", "agents");
  await mkdir(bin, { recursive: true });
  await mkdir(agentsDir, { recursive: true });
  await writeFile(join(agentsDir, "dev.md"), AGENT);
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "home", ".config"));
  vi.stubEnv("HARNESS_DIR", join(root, "harness"));
  vi.stubEnv("PATH", bin);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("tecla p da aba Agentes troca o provedor entre os do PATH", () => {
  it("(a) roda só entre os provedores no PATH; quem não está nunca aparece", async () => {
    await fakeBin("claude");
    await fakeBin("codex");
    const { providersOnPath, rows, applyAgentsKey } = await load();
    const onPath = await providersOnPath();
    expect(onPath).toEqual(["claude-code", "codex"]);

    const [dev] = await rows();
    const first = applyAgentsKey([dev], 0, "p", onPath);
    expect(first?.request?.provider).toBe("codex");
    expect(first?.request?.choice).toEqual({ effort: "high" });

    const second = applyAgentsKey([{ ...dev, provider: "codex" }], 0, "p", onPath);
    expect(second?.request?.provider).toBe("claude-code");

    const seen = new Set<string>();
    let row = dev;
    for (let i = 0; i < 6; i++) {
      const provider = applyAgentsKey([row], 0, "p", onPath)?.request?.provider;
      expect(provider).toBeDefined();
      seen.add(provider!);
      row = { ...row, provider: provider! };
    }
    expect([...seen].sort()).toEqual(["claude-code", "codex"]);
  });

  it("(b) a escolha fica gravada no arquivo do agente e sobrevive a uma releitura do disco", async () => {
    await fakeBin("claude");
    await fakeBin("codex");
    const { providersOnPath, rows, applyAgentsKey, saveChoice } = await load();
    const [dev] = await rows();
    const request = applyAgentsKey([dev], 0, "p", await providersOnPath())?.request;
    expect(request).toBeDefined();
    await saveChoice(request!.agent.file, request!.choice, request!.provider);

    const again = await load();
    const [reread] = await again.rows();
    expect(reread).toMatchObject({ provider: "codex", skills: ["time"] });
    expect(reread.choice).toEqual({ model: undefined, effort: "high" });
    const content = await readFile(join(agentsDir, "dev.md"), "utf8");
    expect(content).toContain("provider: codex");
    expect(content).not.toMatch(/^model:/m);
    expect(content).toContain("Você é o dev.");
  });

  it("(c) com um provedor só no PATH, p não quebra: fica nele, com um aviso", async () => {
    await fakeBin("claude");
    const { providersOnPath, rows, applyAgentsKey } = await load();
    const onPath = await providersOnPath();
    expect(onPath).toEqual(["claude-code"]);
    const [dev] = await rows();
    const hit = applyAgentsKey([dev], 0, "p", onPath);
    expect(hit?.request).toBeUndefined();
    expect(hit?.selected).toBe(0);
    expect(hit?.notice).toContain("Só o claude-code está no PATH");
    const none = applyAgentsKey([dev], 0, "p", []);
    expect(none?.request).toBeUndefined();
    expect(none?.notice).toBeDefined();
    expect(await readFile(join(agentsDir, "dev.md"), "utf8")).toBe(AGENT);
  });

  it("a dica de teclas da aba mostra o p", async () => {
    const { renderTui, initialTuiState } = await import("../src/tui.js");
    const { rows } = await load();
    const screen = renderTui({ records: [], agents: await rows() }, { ...initialTuiState(), view: "agentes" }, Date.now(), 200, 40);
    expect(screen).toContain("p: trocar o provedor");
  });
});
