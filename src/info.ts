import { COORDINATOR } from "./coordinator.js";
import type { Lesson } from "./rolememory.js";
import { lastMessage } from "./tree.js";
import { runOutcome, type AgentDef, type RunRecord } from "./types.js";

/** Os textos (markdown) das abas Memória e Agentes. */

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

export function agentesPage(agents: AgentDef[], records: RunRecord[], path: string): string {
  const live = records.filter((r) => r.status === "running" && !r.orphan);
  const place = (r: RunRecord) => r.card ?? r.epic ?? "trabalho sem épico";
  const rows = agents.flatMap((a) => {
    const runs = records.filter((r) => r.agent === a.name);
    const count = (outcome: string) => runs.filter((r) => runOutcome(r) === outcome).length;
    const cost = runs.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
    const now = live.filter((r) => r.agent === a.name);
    // O coordenador só ocupa a vez quando decide; no resto do tempo ele aguarda o time do épico.
    const led = a.name === COORDINATOR ? [...new Set(live.flatMap((r) => (r.epic && r.agent !== COORDINATOR && !now.some((n) => n.epic === r.epic) && runs.some((c) => c.epic === r.epic) ? r.epic : [])))] : [];
    const each = [...now.map((r) => `trabalhando no ${place(r)}`), ...led.map((e) => `aguardando o time do ${e}`)];
    const state = each.length > 1 ? `${each.length} instâncias` : (each[0] ?? "livre");
    return [`| **${a.name}** | ${state} | ${count("ok")} ok, ${count("failed")} falha | US$ ${cost.toFixed(2)} | ${a.provider}${a.model ? ` ${a.model}` : ""} | ${a.skills.join(", ") || "nenhuma"} |`, ...(each.length > 1 ? each.map((e, i) => `| ${i === each.length - 1 ? "└" : "├"} ${a.name} ${i + 1} | ${e} | | | | |`) : [])];
  });
  return [`| Agente | Agora | Runs | Custo | Provedor | Regras |`, `|---|---|---|---|---|---|`, ...rows, ``, `> Cada épico tem a própria instância do agente, com conversa separada; as instâncias de um papel dividem a memória (aba Memória).`, `> Papéis em ${path}. Plugins do Claude Code: /plugins`].join("\n");
}
