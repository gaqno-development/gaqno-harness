import { expect, it } from "vitest";
import { windowsNodeInWsl } from "../src/platform.js";

it("reconhece o Node do Windows aberto de dentro do WSL, mesmo com a pasta trocada pelo cmd", () => {
  const path = "\\\\wsl.localhost\\Ubuntu\\home\\pessoa\\node_modules\\.bin;C:\\Windows";
  expect(windowsNodeInWsl("win32", { Path: path }, "C:\\Windows")).toBe(true);
  expect(windowsNodeInWsl("win32", { INIT_CWD: "\\\\wsl$\\Ubuntu\\home" }, "C:\\Windows")).toBe(true);
  expect(windowsNodeInWsl("win32", { PATH: "C:\\Windows" }, "C:\\projeto")).toBe(false);
  expect(windowsNodeInWsl("linux", { PATH: path }, "/home/pessoa")).toBe(false);
});
