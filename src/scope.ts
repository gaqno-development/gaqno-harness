import { activeBoard, type HarnessConfig } from "./config.js";
import type { RevisorConfig } from "./revisor.js";

/** O que a tela diz enquanto ninguém escolheu de onde ler as PRs. */
export const NO_ORG = "falta escolher a organização: digite /connect e vá em Pull requests";

/** A organização escolhida; sem escolha, a dona do quadro do GitHub em uso. */
export const chosenOrg = (cfg: HarnessConfig): string | undefined => cfg.org ?? (activeBoard(cfg) === "github" ? cfg.github?.owner : undefined);

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * De onde as PRs podem vir: uma organização só. `revisor.json` vale
 * enquanto falar da mesma; escrito para outra, a conta, os revisores, os
 * repositórios extras e a revisão automática dele misturariam as duas.
 */
export function pullScope(cfg: HarnessConfig, file: RevisorConfig): RevisorConfig {
  const org = chosenOrg(cfg);
  if (!org) return file;
  return file.org && !same(file.org, org) ? { org } : { ...file, org };
}

/** O repositório (dono/nome) é da organização acompanhada? */
export const inScope = (repo: string, { org }: RevisorConfig): boolean => Boolean(org) && same(repo.split("/")[0], org!);
