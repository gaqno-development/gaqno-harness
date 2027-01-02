import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

const filesIn = async (dir: string, toFile: (name: string) => string): Promise<string[]> => (await readdir(dir).catch((): string[] => [])).sort().map(toFile).filter((file) => existsSync(file));

export async function pluginRules(pluginDirs: string[]): Promise<string> {
  const files = (
    await Promise.all(
      pluginDirs.flatMap((dir) => [
        filesIn(join(dir, "skills"), (name) => join(dir, "skills", name, "SKILL.md")),
        filesIn(join(dir, "agents"), (name) => join(dir, "agents", name)),
      ]),
    )
  ).flat();
  if (!files.length) return "";
  return `Suas instruções citam skills e agentes de plugin. Aqui eles são arquivos: leia os que o trabalho pede, antes de começar, e siga as regras deles.\n${files.map((file) => `- ${file}`).join("\n")}`;
}
