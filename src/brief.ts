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

export const CODE_STANDARD = [
  `## Padrão de código`,
  `NUNCA escreva comentário no código, em nenhuma linguagem, nem para explicar, separar seções ou deixar pendência. Nome, tipo, função pequena e teste explicam o código; o motivo de uma decisão vai no commit ou na PR.`,
  `Ao revisar, comentário novo no código é apontamento. Ao editar, remova os do trecho que você mudou. Só ficam as linhas que uma ferramenta lê: shebang, diretiva de compilador ou de lint, e licença.`,
].join("\n");

export function assemblePrompt(agentPrompt: string, skillTexts: string[], body: string): string {
  const parts = [agentPrompt, CODE_STANDARD];
  for (const skill of skillTexts) parts.push(`---\n${skill}`);
  parts.push(`---\n${body}`);
  return parts.join("\n\n");
}
