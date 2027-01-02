import { chmod, readFile, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { processAlive } from "../children.js";
import { mend, type Check, type Finding } from "./types.js";

const PRIVATE_FILES = ["config.json", "mcp-tokens.json"];
const CONFIG_FILES = ["config.json", "boards.json", "mcp-tokens.json"];
const LEFTOVER = /\.(\d+)\.tmp$/;
const SOCKET = /^mcp-(\d+)\.sock$/;

const list = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);

async function invalidJson(path: string): Promise<boolean> {
  const text = await readFile(path, "utf8").catch(() => undefined);
  if (text === undefined) return false;
  try {
    JSON.parse(text);
    return false;
  } catch {
    return true;
  }
}

export const settingsAreValid: Check = async ({ configDir, harnessDir }) => {
  const own = CONFIG_FILES.map((file) => join(configDir, file));
  const roles = (await list(harnessDir)).filter((file) => file.endsWith(".json")).map((file) => join(harnessDir, file));
  const paths = [...new Set([...own, ...roles])];
  const broken = await Promise.all(paths.map(async (path) => ((await invalidJson(path)) ? [path] : [])));
  return broken.flat().map((path): Finding => ({ state: "problem", title: `${path} não é um JSON válido`, next: "abra o arquivo e corrija a vírgula ou a chave que falta antes de usar /connect, que gravaria por cima" }));
};

export const secretsArePrivate: Check = async (context) => {
  const findings = PRIVATE_FILES.map(async (file) => {
    const path = join(context.configDir, file);
    const info = await stat(path).catch(() => undefined);
    if (!info || !(info.mode & 0o077)) return [];
    return [await mend(context, `${file} agora só você lê`, `${file} pode ser lido por outros usuários desta máquina`, () => chmod(path, 0o600))];
  });
  return (await Promise.all(findings)).flat();
};

async function abandoned(dir: string, pattern: RegExp): Promise<string[]> {
  return (await list(dir)).flatMap((file) => {
    const owner = pattern.exec(file)?.[1];
    return owner && !processAlive(Number(owner)) ? [join(dir, file)] : [];
  });
}

export const leftoversAreGone: Check = async (context) => {
  const found = await Promise.all([
    abandoned(context.runsDir, LEFTOVER),
    abandoned(join(context.runsDir, ".."), LEFTOVER),
    abandoned(context.configDir, LEFTOVER),
    abandoned(context.socketsDir, SOCKET),
  ]);
  const paths = found.flat();
  if (!paths.length) return [];
  const what = `${paths.length} ${paths.length === 1 ? "arquivo temporário" : "arquivos temporários"} de processos que já fecharam`;
  return [await mend(context, `apaguei ${what}`, what, () => Promise.all(paths.map((path) => unlink(path))))];
};
