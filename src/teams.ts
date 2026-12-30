import { readFile } from "node:fs/promises";
import type { EpicTeamRule } from "./preset.js";

/** Um time do preset: lead que coordena, membros que executam. */
export interface Team {
  id: string;
  name: string;
  lead: string;
  members: string[];
  focus: string;
}

export async function loadTeams(path: string): Promise<Team[]> {
  const raw = JSON.parse(await readFile(path, "utf8")) as { teams?: Team[] };
  return raw.teams ?? [];
}

/** Épico → time pelas regras de palavra-chave do preset (primeira que casa). */
export function teamForEpic(text: string, rules: EpicTeamRule[]): string | undefined {
  const haystack = text.toLowerCase();
  for (const rule of rules) {
    if (new RegExp(rule.pattern, "i").test(haystack)) return rule.team;
  }
  return undefined;
}

/** O bloco de times pro retrato do Maestro: quem é dono de cada épico e quem lidera. */
export function teamsContext(teams: Team[], rules: EpicTeamRule[], epicTexts: { key: string; summary: string }[]): string {
  if (!teams.length) return "";
  const lines = [``, `TIMES DO PRESET:`];
  for (const team of teams) lines.push(`- ${team.id} (${team.name}) · lead ${team.lead} · membros ${team.members.join(", ")} · ${team.focus}`);
  const owners: string[] = [];
  for (const epic of epicTexts) {
    const teamId = teamForEpic(`${epic.key} ${epic.summary}`, rules);
    const team = teams.find((t) => t.id === teamId);
    if (team) owners.push(`- ${epic.key} → time ${team.id}, lead ${team.lead}`);
  }
  if (owners.length) lines.push(``, `DONOS DOS ÉPICOS:`, ...owners);
  return lines.join("\n");
}
