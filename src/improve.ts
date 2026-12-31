import { maskSecrets } from "./secrets.js";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assemblePrompt, buildBrief } from "./brief.js";
import { runAndRecord } from "./run.js";
import type { AgentDef, Provider } from "./types.js";

/**
 * Integração do método do Harness² (Google Research, Apache-2.0):
 * recursão Propose–Probe–Compose sobre o harness declarativo.
 * - Propose: um modelo improver gera K variantes do prompt do agente.
 * - Probe: a MESMA tarefa roda na base e em cada variante (records reais).
 * - Compose: um juiz compara as saídas contra os critérios do brief e
 *   escolhe a vencedora; a lição vai pra biblioteca (lessons.md) e o
 *   prompt vencedor é ADOTADO no arquivo do agente (com backup).
 * Os pesos do modelo nunca mudam — o que evolui é o harness.
 */

export function parseVariants(text: string, k: number): string[] {
  const parts = text.split(/===VARIANTE\s+\d+===/i).slice(1).map((p) => p.trim()).filter(Boolean);
  return parts.slice(0, k);
}

export function parseChoice(text: string): { choice: "base" | number; lesson: string } {
  const choiceMatch = /ESCOLHA:\s*(base|\d+)/i.exec(text);
  const lessonMatch = /LIÇÃO:\s*(.+)/i.exec(text);
  const raw = choiceMatch?.[1]?.toLowerCase();
  return {
    choice: raw === undefined || raw === "base" ? "base" : Number(raw),
    lesson: lessonMatch?.[1]?.trim() ?? "",
  };
}

export function proposePrompt(agent: AgentDef, task: string, k: number): string {
  return [
    `Você é o improver de harness. O agente abaixo vai executar uma tarefa; proponha ${k} variantes MELHORADAS do PROMPT DO PAPEL dele (só o prompt, sem mudar o papel nem inventar fatos), cada uma atacando um ângulo diferente (clareza de critério, ordem de trabalho, verificação, formato da entrega).`,
    `Responda SOMENTE com os blocos ===VARIANTE 1===, ===VARIANTE 2===${k > 2 ? ", …" : ""}, cada um seguido do prompt completo da variante.`,
    ``,
    `PROMPT ATUAL:`,
    agent.prompt,
    ``,
    `TAREFA:`,
    task,
  ].join("\n");
}

export function judgePrompt(task: string, baseOutput: string, variantOutputs: string[]): string {
  return [
    `Você é o juiz de harness. A mesma tarefa rodou com o prompt base e com variantes de prompt. Compare as entregas contra os critérios de aceite do brief e escolha a melhor.`,
    `Responda SOMENTE neste formato:`,
    `ESCOLHA: base (ou o número da variante vencedora)`,
    `LIÇÃO: <uma frase com a lição apoiada na evidência desta comparação>`,
    ``,
    buildBrief(task),
    ``,
    `ENTREGA BASE:`,
    baseOutput.slice(0, 3000),
    ...variantOutputs.flatMap((out, i) => [``, `ENTREGA VARIANTE ${i + 1}:`, out.slice(0, 3000)]),
  ].join("\n");
}

/** Troca o corpo (prompt) do arquivo do agente mantendo o frontmatter intacto. */
export function replaceAgentBody(content: string, newBody: string): string {
  const match = /^(---\n[\s\S]*?\n---\n?)([\s\S]*)$/.exec(content);
  if (!match) throw new Error("Arquivo do agente sem frontmatter: não dá pra adotar a variante.");
  return `${match[1]}${newBody.trim()}\n`;
}

export interface ImproveResult {
  variants: number;
  choice: "base" | number;
  lesson: string;
  adopted: boolean;
}

export async function runImprove(input: {
  agent: AgentDef;
  task: string;
  k: number;
  executor: Provider;
  improver: Provider;
  judge: Provider;
  harnessDir: string;
  runsDir: string;
  cwd: string;
  epic?: string;
}): Promise<ImproveResult> {
  const { agent, task, k } = input;
  // Propose
  const proposal = await input.improver.run({ prompt: proposePrompt(agent, task, k), cwd: input.cwd });
  const variants = parseVariants(proposal.text, k);
  if (!variants.length) throw new Error(`Improver não devolveu variantes no formato ===VARIANTE n===. Saída: ${proposal.text.slice(0, 300)}`);

  // Probe: base + variantes, todos como runs registrados do épico/tarefa
  const brief = buildBrief(task);
  const probe = async (promptBody: string, label: string) =>
    runAndRecord(input.runsDir, {
      agent: `${agent.name}:${label}`,
      provider: input.executor,
      model: agent.model,
      mode: "improve",
      epic: input.epic,
      task,
      prompt: assemblePrompt(promptBody, [], brief),
      cwd: input.cwd,
    });
  const base = await probe(agent.prompt, "base");
  const variantRecords = [];
  for (let i = 0; i < variants.length; i++) variantRecords.push(await probe(variants[i], `v${i + 1}`));

  // Compose
  const verdict = await input.judge.run({
    prompt: judgePrompt(task, base.output, variantRecords.map((r) => r.output)),
    cwd: input.cwd,
  });
  const { choice, lesson } = parseChoice(verdict.text);

  // Adopt: adota a vencedora no arquivo do agente (backup antes) e guarda a lição
  let adopted = false;
  if (choice !== "base") {
    const file = agent.file;
    const original = await readFile(file, "utf8");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    await writeFile(`${file}.bak-${stamp}`, original);
    await writeFile(file, replaceAgentBody(original, variants[choice - 1]));
    adopted = true;
  }
  if (lesson) {
    await appendFile(join(input.harnessDir, "lessons.md"), maskSecrets(`\n- ${new Date().toISOString().slice(0, 10)} · ${agent.name} · tarefa "${task.slice(0, 60)}" · escolha: ${choice === "base" ? "base" : `variante ${choice}`} · ${lesson}\n`));
  }
  return { variants: variants.length, choice, lesson, adopted };
}
