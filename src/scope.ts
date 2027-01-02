import { activeBoard, type HarnessConfig } from "./config.js";
import type { RevisorConfig } from "./revisor.js";

export const NO_ORG = "falta escolher a organização: digite /connect e vá em Pull requests";

export const chosenOrg = (cfg: HarnessConfig): string | undefined => cfg.org ?? (activeBoard(cfg) === "github" ? cfg.github?.owner : undefined);

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function pullScope(cfg: HarnessConfig, file: RevisorConfig): RevisorConfig {
  const org = chosenOrg(cfg);
  if (!org) return file;
  return file.org && !same(file.org, org) ? { org } : { ...file, org };
}

export const inScope = (repo: string, { org }: RevisorConfig): boolean => Boolean(org) && same(repo.split("/")[0], org!);
