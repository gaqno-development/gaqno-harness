import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const folders = (): string[] => (process.env.PATH ?? "").split(delimiter).filter(Boolean);

export const canWrite = (path: string): Promise<boolean> => access(path, constants.W_OK).then(() => true, () => false);

/** O programa existe no PATH? Procura nas pastas, sem depender de um comando externo. */
export async function onPath(command: string): Promise<boolean> {
  const found = await Promise.all(folders().map((folder) => access(join(folder, command), constants.X_OK).then(() => true, () => false)));
  return found.includes(true);
}

/** Onde os instaladores por usuário põem programas. O shell só passa a ver a pasta num terminal novo; o harness, já. */
export const localBin = (home: string = homedir()): string => join(home, ".local", "bin");

export function includeLocalBin(home?: string): void {
  const folder = localBin(home);
  if (!folders().includes(folder)) process.env.PATH = [...folders(), folder].join(delimiter);
}
