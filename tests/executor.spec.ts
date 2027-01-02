import { describe, expect, it } from "vitest";
import { isInteractiveCommand, parseCommandLine, runCaptured } from "../src/executor.js";

describe("parseCommandLine (a linha de comando da TUI)", () => {
  it("separa argumentos e respeita aspas", () => {
    expect(parseCommandLine("roster")).toEqual(["roster"]);
    expect(parseCommandLine('dispatch dev "montar a grade" --epic PROJX-1')).toEqual(["dispatch", "dev", "montar a grade", "--epic", "PROJX-1"]);
    expect(parseCommandLine("  preset   install   exemplos ")).toEqual(["preset", "install", "exemplos"]);
    expect(parseCommandLine("")).toEqual([]);
  });
});

describe("isInteractiveCommand", () => {
  it("connect precisa do terminal de verdade; o resto roda capturado", () => {
    expect(isInteractiveCommand(["connect"])).toBe(true);
    expect(isInteractiveCommand(["roster"])).toBe(false);
    expect(isInteractiveCommand(["preset", "install", "exemplos"])).toBe(false);
  });
});

describe("runCaptured", () => {
  it("roda o CLI filho e devolve a saída e o exit code", async () => {
    const ok = await runCaptured(process.execPath, ["-e", "console.log('saída do filho')"]);
    expect(ok.exitCode).toBe(0);
    expect(ok.output).toContain("saída do filho");
    const bad = await runCaptured(process.execPath, ["-e", "process.exit(3)"]);
    expect(bad.exitCode).toBe(3);
  });
});
