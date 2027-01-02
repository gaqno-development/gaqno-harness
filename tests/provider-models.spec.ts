import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAgentFile } from "../src/agents.js";
import { pickProvider } from "../src/failover.js";
import { pluginRules } from "../src/plugin-rules.js";
import { codexModels, ModelCatalog, opencodeModels } from "../src/provider-models.js";
import { applyAgentsKey } from "../src/tui/agents-view.js";
import { completionAt } from "../src/tui/complete.js";
import type { AgentRow } from "../src/agent-rows.js";
import type { Provider } from "../src/types.js";

describe("modelos de cada provedor", () => {
  it("lê as listas do Codex e do OpenCode, sem os escondidos e sem linha de aviso", () => {
    expect(codexModels({ data: [{ id: "um" }, { id: "dois", hidden: true }] })).toEqual(["um"]);
    expect(codexModels(undefined)).toEqual([]);
    expect(opencodeModels("baixando catálogo...\ncasa/um\ncasa/grupo/dois:free\n")).toEqual(["casa/um", "casa/grupo/dois:free"]);
  });

  it("pergunta uma vez, e provedor sem lista ou fora do ar fica vazio", async () => {
    let asked = 0;
    const catalog = new ModelCatalog({ bom: async () => [`m${++asked}`], ruim: async () => Promise.reject(new Error("fora do ar")) });
    expect([await catalog.of("bom"), await catalog.of("bom"), await catalog.of("ruim"), await catalog.of("outro")]).toEqual([["m1"], ["m1"], [], []]);
    expect(catalog.peek(["bom", "outro"])).toEqual({ bom: ["m1"], outro: [] });
  });

  it("m roda a lista curta do provedor do agente; lista longa abre o /model com as sugestões", () => {
    const row = { name: "dev", provider: "codex", choice: {} } as AgentRow;
    expect(applyAgentsKey([row], 0, "m", [], { codex: ["um", "dois"] })?.request?.choice.model).toBe("um");
    expect(applyAgentsKey([row], 0, "m", [], { codex: Array.from({ length: 11 }, (_, i) => `m${i}`) })?.type).toBe("/model dev ");
    expect(applyAgentsKey([row], 0, "m")?.type).toBe("/model dev ");
  });

  it("/model sugere os modelos do provedor daquele agente, e some quando o nome está completo", () => {
    const source = { files: [], agents: ["dev"], models: { dev: ["casa/um", "casa/dois"] } };
    const values = (text: string) => completionAt(text, undefined, source)?.items.map((i) => i.value);
    expect(values("/model dev ")).toEqual(["padrao", "casa/um", "casa/dois"]);
    expect(values("/model dev DOIS")).toEqual(["casa/dois"]);
    expect(values("/model dev casa/um")).toBeUndefined();
  });
});

describe("o papel acompanha o provedor", () => {
  it("sem o programa do provedor próprio, outro assume; sem nenhum, fica o próprio", async () => {
    const provider = (id: string, ok: boolean) => ({ id, handsOn: true, available: async () => ({ ok, detail: "" }) }) as Provider;
    const [gone, here] = [provider("a", false), provider("b", true)];
    const pick = (providers: Provider[]) => pickProvider(gone, { providers, records: [], now: 0 });
    expect((await pick([gone, here]))?.id).toBe("b");
    expect((await pick([gone]))?.id).toBe("a");
  });

  it("as regras do plugin viram arquivos para ler", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plugin-"));
    mkdirSync(join(dir, "skills", "revisar"), { recursive: true });
    mkdirSync(join(dir, "skills", "vazia"));
    writeFileSync(join(dir, "skills", "revisar", "SKILL.md"), "regras");
    expect((await pluginRules([dir])).split("\n").slice(1)).toEqual([`- ${join(dir, "skills", "revisar", "SKILL.md")}`]);
    expect(await pluginRules([tmpdir()])).toBe("");
  });

  it("rede e pastas vêm do arquivo do agente, e ninguém ganha sem pedir", () => {
    const agent = (more: string) => parseAgentFile(`---\nname: r\nprovider: x\n${more}---\noi`, "r.md").reach;
    expect(agent("rede: sim\npastas: ~/.cache/r, /dados\n")).toEqual({ network: true, folders: [join(homedir(), ".cache/r"), "/dados"] });
    expect(agent("")).toBeUndefined();
  });
});
