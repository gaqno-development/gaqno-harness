import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBoardsFile, userBoardsPath } from "../src/boards.js";

const USER = '[{"projeto":"MEU"}]';
const LOCAL = '[{"projeto":"LOC"}]';
let root: string;
let userPath: string;
const folder = (name: string) => join(root, name, "harness", "boards.json");
const put = async (path: string, text: string) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "boards-cfg-"));
  userPath = join(root, "xdg", "gaqno-harness", "boards.json");
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("de onde vem o boards.json", () => {
  it("o do usuário segue o XDG_CONFIG_HOME, senão ~/.config", () => {
    expect(userBoardsPath({ XDG_CONFIG_HOME: "/x" })).toBe(join("/x", "gaqno-harness", "boards.json"));
    expect(userBoardsPath({})).toMatch(/\.config[\\/]gaqno-harness[\\/]boards\.json$/);
  });

  it("o quadro de uma pasta não vaza para a outra", async () => {
    await put(folder("a"), LOCAL);
    expect((await readBoardsFile([folder("a"), userPath])).text).toBe(LOCAL);
    expect(await readBoardsFile([folder("b"), userPath])).toEqual({ text: "", path: userPath });
    expect(existsSync(userPath)).toBe(false);
  });

  it("o da pasta vence o do usuário, que vale nas pastas sem o seu", async () => {
    await put(folder("a"), LOCAL);
    await put(userPath, USER);
    expect(await readBoardsFile([folder("a"), userPath])).toEqual({ text: LOCAL, path: folder("a") });
    expect(await readBoardsFile([folder("b"), userPath])).toEqual({ text: USER, path: userPath });
  });
});

describe("HARNESS_DIR no cli", () => {
  it("vazio conta como ausente: usa o harness/ do pacote, não o diretório atual", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "harness-cwd-"));
    const repo = resolve(__dirname, "..");
    try {
      const out = execFileSync(join(repo, "node_modules", ".bin", "tsx"), [join(repo, "src", "cli.ts"), "agents"], {
        cwd,
        env: { ...process.env, HARNESS_DIR: "", HARNESS_RUNS_DIR: join(cwd, "runs") },
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(out).toMatch(/provider/);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 60_000);
});
