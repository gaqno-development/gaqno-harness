/** O parecer que o agente deu na resposta final. Não é o status de execução: um run pode terminar "ok" e pedir mudanças. */
export type Verdict = "aprovado" | "mudanças" | "bloqueado" | "sem veredito";

const SUMMARY_MAX = 160;
const FENCE = /^\s*(```|~~~)/;
/** "Parecer:", "Veredito sobre a API:"; o parecer de um critério ou item não é o da entrega. */
const LABEL = /^(?:parecer|veredito)(?![\p{L}])(?![^:]*(?:crit[ée]rio|item))[^:]{0,60}:\s*/iu;
/** A palavra do veredito e só o que pode vir depois dela: "APROVADO ou MUDANÇAS" e "APROVADO?" ficam de fora. */
const OPENING = /^(APROVADO|MUDAN[ÇC]AS|BLOQUEADO)(?=$|[.:,;!()·—–-]|\s+(?:[(·—–-]|(?:no|na|nos|nas|em|para|sem|por|pelo|pela|até|pedidas|solicitadas|necessárias)(?!\p{L})))/iu;
const CONDITION = /(?<!\p{L})(?:mas|porém|se|só|somente|não|desde|exceto|quando|após|depois|ressalvas?)(?!\p{L})/iu;

const plain = (line: string): string => line.replace(/^\s*#+\s*/, "").replace(/[*`]|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "").trim();

/** As linhas fora de bloco de código. */
function proseLines(text: string): string[] {
  let fenced = false;
  return text.split("\n").filter((line) => {
    if (!FENCE.test(line)) return !fenced;
    fenced = !fenced;
    return false;
  });
}

/** Os vereditos declarados numa linha; vazio quando ela só cita a palavra. */
function verdictsIn(raw: string): Verdict[] {
  const line = plain(raw);
  const label = LABEL.exec(line)?.[0] ?? "";
  const said = line.slice(label.length);
  const word = OPENING.exec(said)?.[1];
  // Sem o rótulo "Parecer:", só a palavra em maiúsculas é veredito.
  if (!word || (!label && word !== word.toUpperCase())) return [];
  if (!label && /^MUDAN[ÇC]AS:$/.test(said)) return []; // título de seção: "o que mudou"
  const found: Verdict[] = [];
  if (/^mudan/i.test(word) || /(?<!\p{L})MUDAN[ÇC]AS(?!\p{L})/u.test(said)) found.push("mudanças");
  if (/^bloq/i.test(word) || /(?<!\p{L})BLOQUEADO(?!\p{L})/u.test(said)) found.push("bloqueado");
  if (/^aprov/i.test(word) && !CONDITION.test(said.split(/[.:]/)[0])) found.push("aprovado");
  return found;
}

/**
 * O veredito declarado no começo de uma linha da resposta. Lista, tabela,
 * citação e código não contam: ali é parecer de um item ou texto de outro.
 * Na dúvida, "sem veredito"; e "aprovado" só vale se nada disser o contrário.
 * "Mudanças" vence "bloqueado": juntos, dizem que a entrega espera correção.
 */
export function parseVerdict(text: string): Verdict {
  const found = new Set(proseLines(text).flatMap(verdictsIn));
  return (["mudanças", "bloqueado", "aprovado"] as const).find((v) => found.has(v)) ?? "sem veredito";
}

/** A entrega numa linha: a primeira com conteúdo, que por convenção do time já diz o resultado. */
export function deliverySummary(text: string): string {
  const lines = proseLines(text).filter((line) => /[\p{L}\p{N}]/u.test(line));
  const summary = plain(lines.find((line) => !/^\s*(#|\|)/.test(line)) ?? lines[0] ?? "");
  return summary.length <= SUMMARY_MAX ? summary : `${summary.slice(0, SUMMARY_MAX - 1)}…`;
}
