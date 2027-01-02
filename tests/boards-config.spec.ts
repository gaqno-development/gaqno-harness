import { chmod, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBoardsFile, userBoardsPath } from "../src/boards.js";

// Injeção de falha no link (como um disco que não aceita hardlink); o resto do fs é o de verdade.
const linkError = vi.hoisted(() => ({ code: undefined as string | undefined, before: undefined as (() => Promise<void>) | undefined }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, link: async (a: string, b: string) => (await linkError.before?.(), linkError.code ? Promise.reject(Object.assign(new Error(linkError.code), { code: linkError.code })) : fs.link(a, b)) };
});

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
afterEach(async () => {
  linkError.code = undefined;
  linkError.before = undefined;
  vi.restoreAllMocks();
  await chmod(join(root, "xdg"), 0o755).catch(() => {});
  await chmod(cfgDir, 0o755).catch(() => {});
  await rm(root, { recursive: true, force: true });
});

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

  it("HARNESS_DIR vazio conta como ausente: lê o arquivo do usuário", async () => {
    await put(userPath, '[{"projeto":"MEU"}]');
    expect(await readBoardsFile({ harnessDir: "", userPath, legacy: [] })).toEqual({ text: '[{"projeto":"MEU"}]', path: userPath });
  });
});

describe("migração que não consegue gravar", () => {
  const stderr = () => vi.spyOn(process.stderr, "write").mockImplementation(() => true);

  it.skipIf(process.getuid?.() === 0)("mkdir sem permissão: devolve o legado, avisa no stderr e não cria nada", async () => {
    await put(pkg, BOARDS);
    await mkdir(join(root, "xdg"));
    await chmod(join(root, "xdg"), 0o555);
    const err = stderr();
    expect(await readBoardsFile({ userPath, legacy: [local, pkg] })).toEqual({ text: BOARDS, path: pkg });
    expect(String(err.mock.calls[0]?.[0])).toMatch(/^aviso: boards\.json não foi copiado .*EACCES.*lendo /);
    expect(existsSync(cfgDir)).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0)("pasta da config sem escrita: devolve o legado e não sobra .tmp", async () => {
    await put(pkg, BOARDS);
    await mkdir(cfgDir, { recursive: true });
    await chmod(cfgDir, 0o555);
    const err = stderr();
    expect(await readBoardsFile({ userPath, legacy: [local, pkg] })).toEqual({ text: BOARDS, path: pkg });
    expect(err).toHaveBeenCalledTimes(1);
    expect(await readdir(cfgDir)).toEqual([]);
  });

  it("link falha (EPERM): devolve o legado, avisa e apaga o .tmp", async () => {
    await put(local, BOARDS);
    linkError.code = "EPERM";
    const err = stderr();
    expect(await readBoardsFile({ userPath, legacy: [local, pkg] })).toEqual({ text: BOARDS, path: local });
    expect(String(err.mock.calls[0]?.[0])).toMatch(/EPERM/);
    expect(await readdir(cfgDir)).toEqual([]);
  });

  it("link com EEXIST (outro processo gravou antes) lê o arquivo do usuário, sem aviso e sem .tmp", async () => {
    await put(local, BOARDS);
    linkError.before = () => writeFile(userPath, '[{"projeto":"MEU"}]');
    linkError.code = "EEXIST";
    const err = stderr();
    expect(await readBoardsFile({ userPath, legacy: [local] })).toEqual({ text: '[{"projeto":"MEU"}]', path: userPath });
    expect(err).not.toHaveBeenCalled();
    expect(await readdir(cfgDir)).toEqual(["boards.json"]);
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
