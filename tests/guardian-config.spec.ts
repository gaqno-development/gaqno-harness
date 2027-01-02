import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadGuardian } from "../src/guard/guardian.js";
import { guardianPath } from "../src/org.js";
import { initialTuiState, renderTui } from "../src/tui.js";

const created: string[] = [];
let home = "";
let packaged = "";

const temp = async (prefix: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
};

const put = async (path: string, value: object): Promise<void> => {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify(value));
};

const screen = async (): Promise<{ agent?: string; text: string }> => {
  const { agent, missing } = await loadGuardian([guardianPath(), join(packaged, "guardiao.json")]);
  const text = renderTui({ records: [], commits: [], linked: { org: "acme", board: "PROJX" }, guard: { agent, missing, entries: [] } }, initialTuiState(), Date.now(), 120, 40);
  return { agent, text };
};

describe("guardiao.json fora do pacote", () => {
  beforeEach(async () => {
    home = await temp("harness-guard-home-");
    packaged = await temp("harness-guard-pkg-");
    vi.stubEnv("HOME", home);
    vi.stubEnv("XDG_CONFIG_HOME", join(home, "cfg"));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  it("a pasta de config do harness guarda o arquivo próprio", () => {
    expect(guardianPath()).toBe(join(home, "cfg", "gaqno-harness", "guardiao.json"));
  });

  it("ligado na config vale mais que o pacote, sem aviso", async () => {
    await put(guardianPath(), { ligado: true, agente: "sentinela" });
    await put(join(packaged, "guardiao.json"), { ligado: false, agente: "vigia" });
    const { agent, text } = await screen();
    expect(agent).toBe("sentinela");
    expect(text).not.toContain("Guardião desligado");
    expect(text).not.toContain("sem guardiao.json");
  });

  it("desligado na config vale mais que o pacote e a TUI avisa", async () => {
    await put(guardianPath(), { ligado: false, agente: "sentinela" });
    await put(join(packaged, "guardiao.json"), { ligado: true, agente: "vigia" });
    const { agent, text } = await screen();
    expect(agent).toBeUndefined();
    expect(text).toContain("Guardião desligado");
  });

  it("sem arquivo na config, usa o do pacote", async () => {
    await put(join(packaged, "guardiao.json"), { ligado: true, agente: "vigia" });
    const { agent, text } = await screen();
    expect(agent).toBe("vigia");
    expect(text).not.toContain("Guardião desligado");
    expect(text).not.toContain("sem guardiao.json");
  });

  it("sem nenhum dos dois arquivos, a TUI avisa", async () => {
    const { agent, text } = await screen();
    expect(agent).toBeUndefined();
    expect(text).toContain("Guardião sem guardiao.json");
  });
});
