import type { Lesson } from "./rolememory.js";
import { lastMessage } from "./tree.js";
import { runOutcome, type AgentDef, type RunRecord } from "./types.js";

/** O texto (markdown) da aba Memória. */

export function memoriaPage(input: { skills: { name: string; summary: string }[]; agents: Pick<AgentDef, "name" | "skills">[]; records: RunRecord[]; dirs: Record<string, string>; shared: boolean; lessons?: { agent: string; lessons: Lesson[] }[]; skillsPath: string }): string {
  const users = (skill: string) => input.agents.filter((a) => a.skills.includes(skill)).map((a) => a.name).join(", ") || "nenhum agente";
  const deliveries = input.records.filter((r) => runOutcome(r) === "ok").slice(-8).reverse();
  return [
    `## Regras que os agentes carregam`,
    ...(input.skills.length ? input.skills.map((s) => `- **${s.name}** (${users(s.name)}): ${s.summary}`) : ["Nenhuma skill neste harness."]),
    ``,
    `## O que cada papel aprendeu`,
    ...((input.lessons ?? []).some((l) => l.lessons.length)
      ? (input.lessons ?? []).flatMap((l) => l.lessons.slice(-6).reverse().map((x) => `- **${l.agent}**${x.from ? ` no ${x.from}` : ""}: ${x.text}`))
      : ["Nada ainda. As instâncias de um papel, uma por épico, dividem o que registrarem aqui."]),
    ``,
    `## O que os agentes entregaram por último`,
    ...(deliveries.length ? deliveries.map((r) => `- **${r.agent}** no ${r.card ?? r.epic ?? "trabalho sem épico"}, ${new Date(r.startedAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}: ${lastMessage(r.output, 160)}`) : ["Nada ainda."]),
    ``,
    `## Pasta de trabalho por épico`,
    ...(Object.keys(input.dirs).length ? Object.entries(input.dirs).map(([key, dir]) => `- **${key}**: ${dir}`) : ["Nenhuma: os agentes rodam na pasta em que o harness foi aberto. Para fixar, crie `workdirs.json` no diretório do harness."]),
    ``,
    `## Memória compartilhada (ai-memory)`,
    input.shared ? `Conectada. Busque com /memory "termo".` : `Não instalada nesta máquina. O harness usa só o que está acima e o histórico dos runs.`,
    ``,
    `> Arquivos das regras: ${input.skillsPath}`,
  ].join("\n");
}
