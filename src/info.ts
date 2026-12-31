import type { Ideia } from "./ideias.js";
import { lastMessage } from "./tree.js";
import { runOutcome, type AgentDef, type RunRecord } from "./types.js";

/** Os textos (markdown) das abas Ideias, Memória e Agentes. */

const OPEN = new Set(["nova", "em análise"]);

export function ideiasPage(ideias: Ideia[], path: string): string {
  const section = (title: string, list: Ideia[]) =>
    list.length ? [`## ${title} (${list.length})`, ...list.flatMap((i) => [``, `- **${i.titulo}** · ${i.estado}`, `  ${i.observacao || "sem observação"}`, `  *impacto ${i.impacto ?? "a avaliar"}, esforço ${i.esforco ?? "a avaliar"}*`]), ``] : [];
  const body = [...section("Abertas", ideias.filter((i) => OPEN.has(i.estado))), ...section("Encerradas", ideias.filter((i) => !OPEN.has(i.estado)))];
  return [...(body.length ? body : ["Nenhuma ideia registrada ainda.", ""]), `> O Maestro registra sozinho quando percebe uma melhoria. Para registrar você mesmo: /ideia "título" "observação"`, `> Arquivo: ${path}`].join("\n");
}

export function memoriaPage(input: { skills: { name: string; summary: string }[]; agents: Pick<AgentDef, "name" | "skills">[]; records: RunRecord[]; dirs: Record<string, string>; shared: boolean; skillsPath: string }): string {
  const users = (skill: string) => input.agents.filter((a) => a.skills.includes(skill)).map((a) => a.name).join(", ") || "nenhum agente";
  const deliveries = input.records.filter((r) => runOutcome(r) === "ok").slice(-8).reverse();
  return [
    `## Regras que os agentes carregam`,
    ...(input.skills.length ? input.skills.map((s) => `- **${s.name}** (${users(s.name)}): ${s.summary}`) : ["Nenhuma skill neste harness."]),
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
  const rows = agents.map((a) => {
    const runs = records.filter((r) => r.agent === a.name);
    const count = (outcome: string) => runs.filter((r) => runOutcome(r) === outcome).length;
    const cost = runs.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
    const now = runs.find((r) => r.status === "running" && !r.orphan);
    return `| **${a.name}** | ${now ? `trabalhando no ${now.card ?? now.epic ?? "trabalho sem épico"}` : "livre"} | ${count("ok")} ok, ${count("failed")} falha | US$ ${cost.toFixed(2)} | ${a.provider}${a.model ? ` ${a.model}` : ""} | ${a.skills.join(", ") || "nenhuma"} |`;
  });
  return [`| Agente | Agora | Runs | Custo | Provedor | Regras |`, `|---|---|---|---|---|---|`, ...rows, ``, `> Papéis em ${path}. Plugins do Claude Code: /plugins`].join("\n");
}
