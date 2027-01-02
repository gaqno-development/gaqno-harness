import { readFile, writeFile } from "node:fs/promises";

/** O modelo e o esforço de cada agente: o que dá para escolher e como a escolha fica no arquivo dele. */

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** Campo ausente: vale o padrão do provedor. */
export interface ModelChoice {
  model?: string;
  effort?: Effort;
}

/** Os apelidos apontam sempre para a versão mais nova. */
const KNOWN_MODELS: Record<string, string[]> = { "claude-code": ["opus", "sonnet", "haiku", "fable"] };
const TAKES_EFFORT = new Set(["claude-code", "codex"]);

/** Como se pede, no comando, para voltar ao padrão do provedor. */
export const DEFAULT_WORD = "padrao";

export const isEffort = (text: string): text is Effort => (EFFORTS as readonly string[]).includes(text);
export const takesEffort = (provider: string): boolean => TAKES_EFFORT.has(provider);
export const choiceLabel = ({ model, effort }: ModelChoice): string => `${model ?? "modelo padrão"}${effort ? ` · esforço ${effort}` : ""}`;

const after = <T>(options: (T | undefined)[], current: T | undefined): T | undefined => options[(options.indexOf(current) + 1) % options.length];

/** O próximo modelo da roda; undefined quando o provedor não tem lista conhecida. */
export function nextModel(provider: string, choice: ModelChoice): ModelChoice | undefined {
  const known = KNOWN_MODELS[provider];
  return known && { ...choice, model: after([undefined, ...known], choice.model) };
}

export function nextEffort(provider: string, choice: ModelChoice): ModelChoice | undefined {
  return takesEffort(provider) ? { ...choice, effort: after([undefined, ...EFFORTS], choice.effort) } : undefined;
}

/** Lê `<modelo|padrao> [esforço]`. Sem o segundo, o esforço de antes continua. */
export function parseChoice(provider: string, current: ModelChoice, [model, effort]: string[]): ModelChoice {
  if (/[\r\n]/.test(model)) throw new Error("o nome do modelo precisa caber em uma linha");
  const choice: ModelChoice = { model: model === DEFAULT_WORD ? undefined : model, effort: current.effort };
  if (effort === undefined) return choice;
  if (effort === DEFAULT_WORD) return { ...choice, effort: undefined };
  if (!isEffort(effort)) throw new Error(`esforço "${effort}" não existe: use ${EFFORTS.join(", ")} ou ${DEFAULT_WORD}`);
  if (!takesEffort(provider)) throw new Error(`o provedor ${provider} não aceita esforço por aqui`);
  return { ...choice, effort };
}

/** O arquivo do agente com a escolha no frontmatter, e o resto intacto. */
export function withChoice(content: string, choice: ModelChoice, provider?: string): string {
  const match = /^---\n([\s\S]*?)\n---/.exec(content);
  if (!match) throw new Error("frontmatter ausente no arquivo do agente");
  if (provider !== undefined && !/^[\w.-]+$/.test(provider)) throw new Error(`provedor "${provider}" inválido`);
  const isProvider = (line: string) => /^provider\s*:/.test(line.trim());
  const kept = match[1].split("\n").filter((line) => !/^(model|effort)\s*:/.test(line.trim())).map((line) => (provider !== undefined && isProvider(line) ? `provider: ${provider}` : line));
  const at = kept.findIndex(isProvider) + 1 || kept.length;
  const added = [...(choice.model ? [`model: ${choice.model}`] : []), ...(choice.effort ? [`effort: ${choice.effort}`] : [])];
  return `---\n${[...kept.slice(0, at), ...added, ...kept.slice(at)].join("\n")}\n---${content.slice(match[0].length)}`;
}

export async function saveChoice(file: string, choice: ModelChoice, provider?: string): Promise<void> {
  await writeFile(file, withChoice(await readFile(file, "utf8"), choice, provider));
}
