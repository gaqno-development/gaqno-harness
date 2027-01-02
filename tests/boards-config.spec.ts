import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBoardsFile, userBoardsPath } from "../src/boards.js";

const BOARDS = '[{"projeto":"KAN","jql":"issuetype = Epic AND statusCategory != Done"}]\n';
let root: string;
let cfgDir: string, userPath: string, local: string, pkg: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "boards-cfg-"));
  cfgDir = join(root, "xdg", "gaqno-harness");
  userPath = join(cfgDir, "boards.json");
  local = join(root, "projeto", "harness", "boards.json");
  pkg = join(root, "npx-cache", "harness", "boards.json");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const put = async (path: string, text: string) => { await mkdir(join(path, ".."), { recursive: true }); await writeFile(path, text); };

describe("boards.json do usuário", () => {
  it("segue o XDG_CONFIG_HOME, senão ~/.config", () => {
    expect(userBoardsPath({ XDG_CONFIG_HOME: "/x" })).toBe(join("/x", "gaqno-harness", "boards.json"));
    expect(userBoardsPath({})).toMatch(/\.config[\\/]gaqno-harness[\\/]boards\.json$/);
  });

  it("migra o legado com o conteúdo idêntico, sem apagar o original nem deixar .tmp", async () => {
    await put(pkg, BOARDS);
    const read = await readBoardsFile({ userPath, legacy: [local, pkg] });
    expect(read).toEqual({ text: BOARDS, path: userPath });
    expect(await readFile(userPath, "utf8")).toBe(BOARDS);
    expect(await readFile(pkg, "utf8")).toBe(BOARDS);
    expect(await readdir(cfgDir)).toEqual(["boards.json"]);
  });

  it("o ./harness do projeto vem antes do pacote", async () => {
    await put(local, '[{"projeto":"LOC"}]');
    await put(pkg, BOARDS);
    expect((await readBoardsFile({ userPath, legacy: [local, pkg] })).text).toBe('[{"projeto":"LOC"}]');
  });

  it("nunca sobrescreve um arquivo de config que já existe", async () => {
    await put(userPath, '[{"projeto":"MEU"}]');
    await put(local, BOARDS);
    const read = await readBoardsFile({ userPath, legacy: [local] });
    expect(read.text).toBe('[{"projeto":"MEU"}]');
    expect(await readFile(userPath, "utf8")).toBe('[{"projeto":"MEU"}]');
  });

  it("continua lendo do caminho novo depois que o pacote/cache é apagado", async () => {
    await put(pkg, BOARDS);
    await readBoardsFile({ userPath, legacy: [local, pkg] });
    await rm(join(root, "npx-cache"), { recursive: true });
    expect(await readBoardsFile({ userPath, legacy: [local, pkg] })).toEqual({ text: BOARDS, path: userPath });
  });

  it("HARNESS_DIR manda e não migra nada", async () => {
    const dir = join(root, "env");
    await put(join(dir, "boards.json"), '[{"projeto":"ENV"}]');
    await put(pkg, BOARDS);
    expect(await readBoardsFile({ harnessDir: dir, userPath, legacy: [pkg] })).toEqual({ text: '[{"projeto":"ENV"}]', path: join(dir, "boards.json") });
    expect(existsSync(userPath)).toBe(false);
  });

  it("sem arquivo nenhum, texto vazio (todos os épicos) e nada é criado", async () => {
    expect(await readBoardsFile({ userPath, legacy: [local, pkg] })).toEqual({ text: "", path: userPath });
    expect(existsSync(cfgDir)).toBe(false);
  });
});
