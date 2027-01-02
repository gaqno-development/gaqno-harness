export type Verdict = "aprovado" | "mudanças" | "bloqueado" | "sem veredito";

const SUMMARY_MAX = 160;
const FENCE = /^\s*(```|~~~)/;
const LABEL = /^(?:parecer|veredito)(?![\p{L}])(?![^:]*(?:crit[ée]rio|item))[^:]{0,60}:\s*/iu;
const OPENING = /^(APROVADO|MUDAN[ÇC]AS|BLOQUEADO)(?=$|[.:,;!()·—–-]|\s+(?:[(·—–-]|(?:no|na|nos|nas|em|para|sem|por|pelo|pela|até|pedidas|solicitadas|necessárias)(?!\p{L})))/iu;
const CONDITION = /(?<!\p{L})(?:mas|porém|se|só|somente|não|desde|exceto|quando|após|depois|ressalvas?)(?!\p{L})/iu;

const plain = (line: string): string => line.replace(/^\s*#+\s*/, "").replace(/[*`]|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "").trim();

function proseLines(text: string): string[] {
  let fenced = false;
  return text.split("\n").filter((line) => {
    if (!FENCE.test(line)) return !fenced;
    fenced = !fenced;
    return false;
  });
}

function verdictsIn(raw: string): Verdict[] {
  const line = plain(raw);
  const label = LABEL.exec(line)?.[0] ?? "";
  const said = line.slice(label.length);
  const word = OPENING.exec(said)?.[1];
  if (!word || (!label && word !== word.toUpperCase())) return [];
  if (!label && /^MUDAN[ÇC]AS:$/.test(said)) return [];
  const found: Verdict[] = [];
  if (/^mudan/i.test(word) || /(?<!\p{L})MUDAN[ÇC]AS(?!\p{L})/u.test(said)) found.push("mudanças");
  if (/^bloq/i.test(word) || /(?<!\p{L})BLOQUEADO(?!\p{L})/u.test(said)) found.push("bloqueado");
  if (/^aprov/i.test(word) && !CONDITION.test(said.split(/[.:]/)[0])) found.push("aprovado");
  return found;
}

export function parseVerdict(text: string): Verdict {
  const found = new Set(proseLines(text).flatMap(verdictsIn));
  return (["mudanças", "bloqueado", "aprovado"] as const).find((v) => found.has(v)) ?? "sem veredito";
}

export function deliverySummary(text: string): string {
  const lines = proseLines(text).filter((line) => /[\p{L}\p{N}]/u.test(line));
  const summary = plain(lines.find((line) => !/^\s*(#|\|)/.test(line)) ?? lines[0] ?? "");
  return summary.length <= SUMMARY_MAX ? summary : `${summary.slice(0, SUMMARY_MAX - 1)}…`;
}
