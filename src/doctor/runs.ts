import { mkdir, readFile, readdir, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { RunFiles } from "../run-files.js";
import { cancelRunById } from "../run.js";
import { mend, type Check } from "./types.js";

const ABANDONED_AFTER_MS = 24 * 60 * 60_000;

async function unreadable(path: string): Promise<boolean> {
  const text = await readFile(path, "utf8").catch(() => undefined);
  if (text === undefined) return false;
  try {
    return typeof (JSON.parse(text) as { id?: unknown } | null)?.id !== "string";
  } catch {
    return true;
  }
}

export const historyIsReadable: Check = async (context) => {
  const files = (await readdir(context.runsDir).catch(() => [])).filter((file) => file.endsWith(".json")).map((file) => join(context.runsDir, file));
  const broken = (await Promise.all(files.map(async (path) => ((await unreadable(path)) ? [path] : [])))).flat();
  if (!broken.length) return [];
  const quarantine = join(context.runsDir, "..", "quarentena");
  const what = `${broken.length} ${broken.length === 1 ? "registro ilegível" : "registros ilegíveis"} no histórico`;
  const work = async () => {
    await mkdir(quarantine, { recursive: true });
    await Promise.all(broken.map((path) => rename(path, join(quarantine, basename(path)))));
  };
  return [await mend(context, `movi ${what} para ${quarantine}`, what, work)];
};

export const noAbandonedRuns: Check = async (context) => {
  const stuck = new RunFiles(context.runsDir).read().filter((run) => run.orphan && context.now - Date.parse(run.updatedAt ?? run.startedAt) > ABANDONED_AFTER_MS);
  if (!stuck.length) return [];
  const what = `${stuck.length} ${stuck.length === 1 ? "trabalho parado" : "trabalhos parados"} há mais de um dia, sem processo`;
  return [await mend(context, `encerrei ${what}`, what, () => Promise.all(stuck.map(({ id }) => cancelRunById(context.runsDir, id))))];
};
