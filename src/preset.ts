import { copyFile, mkdir, readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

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

export async function installPreset(
  presetDir: string,
  targetDir: string,
): Promise<{ installed: string[]; skipped: string[] }> {
  const installed: string[] = [];
  const skipped: string[] = [];
  for (const sub of ["agents", "skills"]) {
    for (const file of await collectFiles(join(presetDir, sub))) {
      const rel = join(sub, file);
      const dest = join(targetDir, rel);
      await mkdir(join(dest, ".."), { recursive: true });
      try {
        await copyFile(join(presetDir, rel), dest, 1 /* COPYFILE_EXCL: falha se já existe */);
        installed.push(rel);
      } catch {
        skipped.push(rel);
      }
    }
  }
  for (const root of ["teams.json", "preset.json"]) {
    const dest = join(targetDir, root);
    try {
      await copyFile(join(presetDir, root), dest, 1);
      installed.push(root);
    } catch {
      skipped.push(root);
    }
  }
  return { installed, skipped };
}
