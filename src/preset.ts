import { copyFile, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Presets: pacotes declarativos (agentes + skills + times) que se
 * instalam no diretório do harness. Instalar NUNCA sobrescreve um
 * arquivo que já existe no destino — edição do usuário é sagrada;
 * conflito é reportado em `skipped`.
 */
export interface EpicTeamRule {
  pattern: string;
  team: string;
}

export interface Preset {
  name: string;
  description: string;
  epicTeamRules: EpicTeamRule[];
}

export async function listPresets(presetsDir: string): Promise<string[]> {
  const entries = await readdir(presetsDir, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

export async function loadPreset(dir: string): Promise<Preset> {
  const raw = JSON.parse(await readFile(join(dir, "preset.json"), "utf8")) as Partial<Preset>;
  if (!raw.name) throw new Error(`preset inválido em ${dir}: preset.json sem "name"`);
  return { name: raw.name, description: raw.description ?? "", epicTeamRules: raw.epicTeamRules ?? [] };
}

async function collectFiles(dir: string, base = dir): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collectFiles(path, base)));
    else files.push(relative(base, path));
  }
  return files;
}

/**
 * Os presets são conteúdo do PACOTE (harness/presets/ ao lado do dist),
 * nunca do diretório ativo do usuário — é lá que eles são instalados.
 * Procurar no HARNESS_DIR ativo foi o bug da instalação via npx: num
 * diretório novo, a origem não existia e tudo virava "preservado".
 */
export function bundledPresetsDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "harness", "presets");
}

export async function installPreset(
  presetDir: string,
  targetDir: string,
): Promise<{ installed: string[]; skipped: string[] }> {
  const installed: string[] = [];
  const skipped: string[] = [];
  const copy = async (rel: string) => {
    const dest = join(targetDir, rel);
    await mkdir(join(dest, ".."), { recursive: true });
    try {
      await copyFile(join(presetDir, rel), dest, 1 /* COPYFILE_EXCL: falha se já existe */);
      installed.push(rel);
    } catch (err) {
      // Só EEXIST é "preservado"; origem faltando é erro de verdade.
      if ((err as NodeJS.ErrnoException).code === "EEXIST") skipped.push(rel);
      else throw err;
    }
  };
  for (const sub of ["agents", "skills"]) {
    for (const file of await collectFiles(join(presetDir, sub))) {
      await copy(join(sub, file));
    }
  }
  for (const root of ["teams.json", "preset.json"]) await copy(root);
  return { installed, skipped };
}
