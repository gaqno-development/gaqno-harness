import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installPreset, listPresets, loadPreset } from "../src/preset.js";
import { prestigeFromRuns, renderRoster } from "../src/roster.js";
import { loadTeams, teamForEpic } from "../src/teams.js";
import type { RunRecord } from "../src/types.js";

describe("preset: formato e instalação", () => {
  it("lista e carrega o preset de exemplos que vai no pacote", async () => {
    const presetsDir = join(process.cwd(), "harness", "presets");
    const names = await listPresets(presetsDir);
    expect(names).toContain("exemplos");
    const preset = await loadPreset(join(presetsDir, "exemplos"));
    expect(preset.name).toBe("exemplos");
    expect(preset.epicTeamRules.length).toBeGreaterThan(0);
  });

  it("instalar copia agentes/skills e NUNCA sobrescreve arquivo existente", async () => {
    const target = await mkdtemp(join(tmpdir(), "harness-alvo-"));
    await writeFile(join(target, "preset-marker.txt"), "x").catch(() => {});
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(target, "agents"), { recursive: true });
    await writeFile(join(target, "agents", "ux-lead.md"), "MINHA EDIÇÃO");
    const result = await installPreset(join(process.cwd(), "harness", "presets", "exemplos"), target);
    expect(result.installed.length).toBeGreaterThan(10);
    expect(result.skipped).toContain("agents/ux-lead.md");
    expect(await readFile(join(target, "agents", "ux-lead.md"), "utf8")).toBe("MINHA EDIÇÃO");
  });
});

describe("preset: os exemplos moram no PACOTE, não no diretório ativo do usuário", () => {
  it("bundledPresetsDir aponta pros presets empacotados (onde o exemplos existe)", async () => {
    const { bundledPresetsDir, listPresets } = await import("../src/preset.js");
    expect(await listPresets(bundledPresetsDir())).toContain("exemplos");
  });

  it("instalar de uma origem inexistente ERRA — nunca finge que preservou", async () => {
    const target = await mkdtemp(join(tmpdir(), "harness-preset-"));
    await expect(installPreset(join(target, "nao-existe"), target)).rejects.toThrow();
  });
});

describe("teams: estrutura e épico → time", () => {
  it("o teams.json dos exemplos é íntegro: leads e membros existem como agentes", async () => {
    const base = join(process.cwd(), "harness", "presets", "exemplos");
    const teams = await loadTeams(join(base, "teams.json"));
    expect(teams.map((t) => t.id)).toEqual(expect.arrayContaining(["ux", "marketing", "financeiro"]));
    const { loadAgents } = await import("../src/agents.js");
    const agents = await loadAgents(join(base, "agents"));
    const names = new Set(agents.map((a) => a.name));
    for (const team of teams) {
      expect(names.has(team.lead), `lead ${team.lead}`).toBe(true);
      for (const member of team.members) expect(names.has(member), `membro ${member}`).toBe(true);
    }
  });

  it("épico casa com o time pela regra de palavra-chave; sem match, undefined", async () => {
    const preset = await loadPreset(join(process.cwd(), "harness", "presets", "exemplos"));
    expect(teamForEpic("Redesign da tela de campanhas e usabilidade", preset.epicTeamRules)).toBe("ux");
    expect(teamForEpic("Campanha de lançamento e conteúdo", preset.epicTeamRules)).toBe("marketing");
    expect(teamForEpic("Fechamento e conciliação do mês", preset.epicTeamRules)).toBe("financeiro");
    expect(teamForEpic("Assunto sem relação nenhuma", preset.epicTeamRules)).toBeUndefined();
  });
});

describe("roster: prestígio derivado dos runs (regra do office: 10 pts por entrega verificada)", () => {
  const record = (partial: Partial<RunRecord>): RunRecord => ({
    id: "x",
    agent: "ux-lead",
    provider: "fake",
    mode: "dispatch",
    task: "t",
    startedAt: "2026-12-30T00:00:00.000Z",
    durationMs: 1,
    exitCode: 0,
    output: "",
    ...partial,
  });
  it("exit 0 soma 10; falha e running não somam", () => {
    const table = prestigeFromRuns([
      record({}),
      record({}),
      record({ agent: "ux-designer", exitCode: 1 }),
      record({ agent: "ux-designer", status: "running" }),
    ]);
    expect(table.get("ux-lead")).toBe(20);
    expect(table.get("ux-designer")).toBeUndefined();
    expect(renderRoster(table)).toContain("ux-lead");
  });
});
