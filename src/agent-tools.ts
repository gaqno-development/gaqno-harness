import { loadConfig, saveConfig } from "./config.js";

export type AgentTools = Record<string, string[]>;

export const EVERYTHING = "*";

export const serverOf = (entry: string): string => entry.split("/")[0];

export const grantedTools = async (): Promise<AgentTools> => (await loadConfig()).agentTools ?? {};

export async function grantServer(server: string, agents: string[], everything: boolean): Promise<void> {
  const granted = await grantedTools();
  const entry = everything ? `${server}/${EVERYTHING}` : server;
  const names = new Set([...Object.keys(granted), ...agents]);
  const next = [...names].map((agent): [string, string[]] => [agent, [...(granted[agent] ?? []).filter((kept) => serverOf(kept) !== server), ...(agents.includes(agent) ? [entry] : [])]]);
  await saveConfig({ agentTools: Object.fromEntries(next.filter(([, entries]) => entries.length)) });
}

export const withGranted = (declared: string[] | undefined, granted: string[] | undefined): string[] | undefined => (granted?.length ? [...new Set([...(declared ?? []), ...granted])] : declared);
