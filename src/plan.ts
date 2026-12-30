import type { HarnessRun } from "./contract.js";

/**
 * Planner do v2: pede ao provedor um plano em JSON (tarefas + critérios
 * de aceite por tarefa). Parse tolerante (cerca de código, texto ao
 * redor); sem JSON válido, o plano é a tarefa única com o critério
 * padrão — o loop nunca trava por formato.
 */
export type Plan = NonNullable<HarnessRun["plan"]>;

export function plannerPrompt(itemKey: string, title: string, context: string): string {
  return [
    `Você é o Planner do Agent Harness. Quebre o item abaixo em tarefas executáveis, cada uma com critérios de aceite verificáveis.`,
    `Responda SOMENTE com JSON neste formato: {"tasks":[{"id":"t1","title":"...","acceptance":["..."]}]}`,
    ``,
    `ITEM: ${itemKey} — ${title}`,
    context ? `\nCONTEXTO DO BOARD:\n${context}` : "",
  ].join("\n");
}

export function parsePlan(text: string, fallbackTitle: string): Plan {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const data = JSON.parse(text.slice(start, end + 1)) as Plan;
      if (Array.isArray(data.tasks) && data.tasks.length) {
        return {
          tasks: data.tasks.map((t, i) => ({
            id: t.id || `t${i + 1}`,
            title: String(t.title ?? `Tarefa ${i + 1}`),
            acceptance: Array.isArray(t.acceptance) ? t.acceptance.map(String) : [],
          })),
        };
      }
    } catch {
      // cai pro fallback abaixo
    }
  }
  return { tasks: [{ id: "t1", title: fallbackTitle, acceptance: ["entrega responde ao item e passa na verificação"] }] };
}
