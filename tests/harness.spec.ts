import { describe, expect, it } from "vitest";
import { parseAgentFile } from "../src/agents.js";
import { assemblePrompt, buildBrief } from "../src/brief.js";
import { fakeProvider } from "../src/providers.js";

describe("parseAgentFile", () => {
  it("lê frontmatter e corpo", () => {
    const agent = parseAgentFile(
      ["---", "name: dev", "provider: claude-code", "model: opus", "skills: ponytail, tdd", "---", "Você é um dev."].join("\n"),
      "dev.md",
    );
    expect(agent.name).toBe("dev");
    expect(agent.provider).toBe("claude-code");
    expect(agent.model).toBe("opus");
    expect(agent.skills).toEqual(["ponytail", "tdd"]);
    expect(agent.prompt).toBe("Você é um dev.");
  });

  it("rejeita arquivo sem provider", () => {
    expect(() => parseAgentFile(["---", "name: dev", "---", "corpo"].join("\n"), "dev.md")).toThrow(/provider/);
  });

  it("rejeita arquivo sem frontmatter", () => {
    expect(() => parseAgentFile("só corpo", "dev.md")).toThrow(/frontmatter/);
  });
});

describe("buildBrief", () => {
  it("carrega as 4 seções do protocolo do office", () => {
    const brief = buildBrief("Corrigir o login");
    expect(brief).toContain("Corrigir o login");
    expect(brief).toContain("Critérios de aceite");
    expect(brief).toContain("Evidência exigida");
    expect(brief).toContain("Condições de parada");
  });
});

describe("assemblePrompt + fake provider", () => {
  it("monta papel + skill + corpo e o fake executa sem gastar token", async () => {
    const prompt = assemblePrompt("PAPEL", ["SKILL X"], "TAREFA");
    expect(prompt).toContain("PAPEL");
    expect(prompt).toContain("SKILL X");
    expect(prompt).toContain("TAREFA");
    const result = await fakeProvider.run({ prompt, cwd: process.cwd() });
    expect(result.exitCode).toBe(0);
    expect(result.costUsd).toBe(0);
    expect(result.text).toContain(String(prompt.length));
  });
});
