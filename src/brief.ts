/**
 * O brief do office: todo despacho carrega resultado esperado, critérios
 * de aceite verificáveis, evidência exigida e condições de parada. É o
 * protocolo da operação virado template — despacho sem critério de
 * aceite não sai.
 */
export function buildBrief(task: string): string {
  return [
    `# Despacho`,
    ``,
    `## Resultado esperado`,
    task,
    ``,
    `## Critérios de aceite (verificáveis)`,
    `- O resultado acima está entregue e demonstrável (teste, captura, log ou número).`,
    `- Nada fora do escopo do resultado foi alterado.`,
    ``,
    `## Evidência exigida na volta`,
    `Relatório de entrega em 4 itens: (1) o que foi feito, (2) números de teste (verde × falha; sem teste, diga plainly), (3) o que ficou de fora e por quê, (4) o próximo passo.`,
    ``,
    `## Condições de parada`,
    `Pare e reporte o impedimento em 3 partes (o que tentou, quem destrava, qual decisão é pedida) se: faltar acesso ou credencial, o critério de aceite se mostrar impossível, ou a mudança sair do escopo do resultado.`,
  ].join("\n");
}

/** Prompt final = papel do agente + skills declaradas + (brief, no dispatch) ou tarefa direta (no run). */
export function assemblePrompt(agentPrompt: string, skillTexts: string[], body: string): string {
  const parts = [agentPrompt];
  for (const skill of skillTexts) parts.push(`---\n${skill}`);
  parts.push(`---\n${body}`);
  return parts.join("\n\n");
}
