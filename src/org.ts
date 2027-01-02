import { cpSync, existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const VALID_NAME = /^[\w-][\w.-]*$/;
const PACKAGED_ROLES = ["agents", "skills"];

export function checkOrgName(name: string | undefined): string {
  if (!name || !VALID_NAME.test(name)) throw new Error(`nome de organização inválido: "${name ?? ""}". Use letras, números, ponto, hífen ou sublinhado`);
  return name;
}

export const currentOrg = (env: NodeJS.ProcessEnv = process.env): string | undefined => env.HARNESS_ORG || undefined;

const baseDir = (env: NodeJS.ProcessEnv): string => join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "gaqno-harness");
export const guardianPath = (env: NodeJS.ProcessEnv = process.env): string => join(baseDir(env), "guardiao.json");
const orgsDir = (env: NodeJS.ProcessEnv): string => join(baseDir(env), "orgs");

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  const org = currentOrg(env);
  return org ? join(orgsDir(env), checkOrgName(org)) : baseDir(env);
}

export async function listOrgs(env: NodeJS.ProcessEnv = process.env): Promise<{ name: string; config: string }[]> {
  const entries = await readdir(orgsDir(env), { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory() && VALID_NAME.test(entry.name))
    .map(({ name }) => ({ name, config: join(orgsDir(env), name, "config.json") }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function takeOrgFlag(args: string[]): { org?: string; args: string[] } {
  const at = args.indexOf("--org");
  if (at < 0) return { args };
  return { org: checkOrgName(args[at + 1]), args: [...args.slice(0, at), ...args.slice(at + 2)] };
}

export function orgRoles(packaged: string, dir: string = configDir()): string {
  const roles = join(dir, "harness");
  for (const folder of PACKAGED_ROLES) {
    const source = join(packaged, folder);
    if (existsSync(source)) cpSync(source, join(roles, folder), { recursive: true, force: false });
  }
  return roles;
}

export const orgRuns = (dir: string = configDir()): string => join(dir, "state", "runs");
