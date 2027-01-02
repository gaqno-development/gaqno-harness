import { missingEssentials, type CheckedConnection } from "../connections/catalog.js";
import type { DepsConfig, DepStatus } from "../deps.js";
import type { Check, Finding } from "./types.js";

const BROKEN_LINK = ["login", "offline", "setup"];

export const connectionsAnswer = (checkAll: () => Promise<CheckedConnection[]>): Check => async () => {
  const checked = await checkAll();
  const missing = missingEssentials(checked).map((what): Finding => ({ state: "problem", title: `falta conectar ${what}`, next: "digite /connect" }));
  const broken = checked
    .filter(({ health }) => health?.linked && BROKEN_LINK.includes(health.state))
    .map(({ connection, health }): Finding => ({ state: "problem", title: `${connection.label}: ${health!.detail}`, next: "digite /connect" }));
  return [...missing, ...broken];
};

export const dependenciesAreInstalled = (config: () => Promise<DepsConfig>, ensure: (config: DepsConfig, install: boolean) => Promise<DepStatus[]>): Check => async ({ repair }) => {
  const wanted = await config();
  const names = [...(wanted.plugins ?? []), ...(wanted.aiMemory ? ["ai-memory"] : [])];
  if (!names.length) return [];
  const missingIn = (all: DepStatus[]) => all.filter(({ name, state }) => names.includes(name) && state !== "ok");
  const before = missingIn(await ensure(wanted, false));
  if (!before.length || !repair) return before.map(({ name, state, detail }): Finding => ({ state: state === "falta" ? "fixable" : "problem", title: `${name}: ${detail}` }));
  const after = missingIn(await ensure(wanted, true));
  return before.map(({ name }): Finding => {
    const still = after.find((dep) => dep.name === name);
    return still ? { state: "problem", title: `${name}: ${still.detail}`, next: "rode: gaqno-harness deps --instalar" } : { state: "fixed", title: `instalei ${name}` };
  });
};
