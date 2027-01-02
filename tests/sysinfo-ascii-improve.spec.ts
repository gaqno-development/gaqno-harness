import { describe, expect, it } from "vitest";
import { splashFrame } from "../src/ascii.js";
import { compactLogoLines, logoLines } from "../src/tui/logo.js";
import { parseChoice, parseVariants, replaceAgentBody } from "../src/improve.js";
import { cpuRatio, machineLine, machineText, parseCpuTicks, parseVmHwmKb, ramBar, resourcesLabel, sumResources } from "../src/sysinfo.js";

describe("sysinfo", () => {
  it("parseia VmHWM e ticks do /proc", () => {
    expect(parseVmHwmKb("Name:\tx\nVmHWM:\t  204800 kB\nVmRSS:\t1 kB")).toBe(204800);
    expect(parseVmHwmKb("sem campo")).toBeUndefined();
    // comm com parênteses e espaços: os campos 14/15 vêm depois do último ')'
    const stat = "123 (node --title a b) S 1 2 3 4 5 6 7 8 9 10 300 50 0 0 20 0";
    expect(parseCpuTicks(stat)).toBe(350);
  });

  it("CPU sai em porcentagem do que foi usado entre duas leituras", () => {
    expect(cpuRatio({ busy: 100, total: 1000 }, { busy: 175, total: 1100 })).toBe(0.75);
    expect(cpuRatio({ busy: 100, total: 1000 }, { busy: 100, total: 1000 })).toBeUndefined();
    const info = { cores: 4, load1: 9, cpu: 0.75, totalGb: 8, usedGb: 4 };
    expect(machineText(info)).toMatch(/CPU █+░+  75%  RAM █+░+  50% 4\.0\/8\.0 GB/);
    expect(machineText(info, true)).toBe("CPU  75%  RAM  50%");
    expect(machineText({ ...info, cpu: undefined })).toMatch(/CPU ░+   --/);
  });

  it("machineLine e ramBar formatam sem inventar", () => {
    expect(ramBar(3, 6, 10)).toBe("█████░░░░░");
    expect(machineLine({ cores: 4, load1: 0.5, totalGb: 8, usedGb: 4 })).toContain("CPU 0.50/4");
    expect(machineLine({ cores: 4, load1: 0.5, totalGb: 8, usedGb: 4 })).toContain("4.0/8.0 GB");
  });

  it("resourcesLabel soma parede, CPU, RAM e custo; omite o que não foi medido", () => {
    const label = resourcesLabel([
      { durationMs: 2000, cpuMs: 1500, peakMemMb: 300, costUsd: 0.01 },
      { durationMs: 1000, cpuMs: 500, peakMemMb: 500, costUsd: 0.02 },
    ]);
    expect(label).toContain("3s parede");
    expect(label).toContain("CPU 2.0s");
    expect(label).toContain("RAM pico 500 MB");
    expect(label).toContain("US$ 0.0300");
    expect(resourcesLabel([{ durationMs: 1000 }])).not.toContain("CPU");
    expect(sumResources([{ durationMs: 1 }]).hasMem).toBe(false);
  });
});

describe("ascii", () => {
  it("a abertura usa o mesmo logo do painel, com a versão curta em terminal estreito", () => {
    const wide = splashFrame(0, "carregando…", 120);
    for (const line of logoLines()) expect(wide).toContain(line);
    expect(wide).toContain("carregando…");
    const narrow = splashFrame(0, "carregando…", 40);
    expect(narrow).toContain(compactLogoLines()[0]);
    expect(Math.max(...narrow.split("\n").map((line) => line.length))).toBeLessThanOrEqual(40);
  });
});

describe("improve (Harness²)", () => {
  it("parseia variantes e a escolha do juiz", () => {
    const text = "===VARIANTE 1===\nprompt um\n===VARIANTE 2===\nprompt dois\nlixo final";
    expect(parseVariants(text, 2)).toEqual(["prompt um", "prompt dois\nlixo final"].map((s) => s.trim()));
    expect(parseChoice("ESCOLHA: 2\nLIÇÃO: verificar antes de afirmar")).toEqual({ choice: 2, lesson: "verificar antes de afirmar" });
    expect(parseChoice("ESCOLHA: base").choice).toBe("base");
    expect(parseChoice("sem formato").choice).toBe("base");
  });

  it("replaceAgentBody preserva o frontmatter e troca só o corpo", () => {
    const original = "---\nname: dev\nprovider: fake\n---\ncorpo velho\n";
    const next = replaceAgentBody(original, "corpo novo");
    expect(next).toContain("name: dev");
    expect(next).toContain("corpo novo");
    expect(next).not.toContain("corpo velho");
  });
});
