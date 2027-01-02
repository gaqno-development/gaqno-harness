import { expect, it, vi } from "vitest";
import { includeUserBins } from "../src/path.js";
import { windowsNodeInWsl } from "../src/platform.js";

it("reconhece o Node do Windows aberto de dentro do WSL, mesmo com a pasta trocada pelo cmd", () => {
  const path = "\\\\wsl.localhost\\Ubuntu\\home\\pessoa\\node_modules\\.bin;C:\\Windows";
  expect(windowsNodeInWsl("win32", { Path: path }, "C:\\Windows")).toBe(true);
  expect(windowsNodeInWsl("win32", { INIT_CWD: "\\\\wsl$\\Ubuntu\\home" }, "C:\\Windows")).toBe(true);
  expect(windowsNodeInWsl("win32", { PATH: "C:\\Windows" }, "C:\\projeto")).toBe(false);
  expect(windowsNodeInWsl("linux", { PATH: path }, "/home/pessoa")).toBe(false);
});

it("as pastas de programas do usuário entram no PATH uma vez só, com o OpenCode oficial na frente", () => {
  vi.stubEnv("PATH", "/bin");
  includeUserBins("/casa");
  includeUserBins("/casa");
  expect(process.env.PATH).toBe("/casa/.opencode/bin:/bin:/casa/.local/bin");
  vi.unstubAllEnvs();
});
