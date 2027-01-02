import { spawnSync } from "node:child_process";
import { envWithoutConfig } from "./config.js";
import { PACKAGE, type PendingUpdate } from "./doctor/updates.js";

export const RESTART_NOTE = "HARNESS_RESTART_NOTE";

export interface Relaunch {
  command: string;
  args: string[];
  note: string;
}

export async function prepareRelaunch(update: PendingUpdate | undefined, self: string[]): Promise<Relaunch> {
  const [command, ...args] = self;
  const same = { command, args };
  if (!update) return { ...same, note: "painel reiniciado" };
  if (update.blocked) return { ...same, note: `painel reiniciado na mesma versão: ${update.blocked}` };
  if (update.way === "npx") return { command: "npx", args: ["--yes", PACKAGE], note: "harness atualizado e reiniciado" };
  return update.apply().then(
    () => ({ ...same, note: "harness atualizado e reiniciado" }),
    (err: Error) => ({ ...same, note: `painel reiniciado, mas a atualização falhou: ${err.message}` }),
  );
}

export function relaunch({ command, args, note }: Relaunch): number {
  const { status, error } = spawnSync(command, args, { stdio: "inherit", env: { ...envWithoutConfig(), [RESTART_NOTE]: note } });
  if (error) console.error(`não consegui reabrir o harness (${error.message}): abra de novo com o comando de sempre`);
  return status ?? 1;
}
