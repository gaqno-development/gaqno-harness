import { DEFAULT_WORD } from "../model-choice.js";
import { accent, muted, padEndVisible, selected as selectedStyle, truncateVisible } from "../theme.js";

export const SLASH_COMMANDS: { name: string; hint: string; args?: "agent" | "text" }[] = [
  { name: "status", hint: "últimos runs" },
  { name: "epics", hint: "épicos em andamento associados a você" },
  { name: "items", hint: "itens do board ativo, por status" },
  { name: "agents", hint: "agentes declarativos deste projeto" },
  { name: "model", hint: "<agente> <modelo|padrao> [esforço] troca o modelo de um agente", args: "agent" },
  { name: "dispatch", hint: '<agente> "<tarefa>" com o brief do office', args: "agent" },
  { name: "run", hint: '<agente> "<tarefa>" direto no provedor', args: "agent" },
  { name: "work", hint: "<KEY|título> pipeline com aprovação e commit", args: "text" },
  { name: "runs", hint: "runs do pipeline e seus estados" },
  { name: "approve", hint: "<runId> aprova e commita", args: "text" },
  { name: "reject", hint: "<runId> rejeita", args: "text" },
  { name: "stop", hint: "<runId> cancela um run", args: "text" },
  { name: "providers", hint: "provedores e a disponibilidade de cada um" },
  { name: "plugins", hint: "plugins do Claude Code instalados" },
  { name: "ideias", hint: "ideias registradas da operação" },
  { name: "ideia", hint: '"<título>" "<observação>" registra uma ideia', args: "text" },
  { name: "memory", hint: '"<busca>" na memória compartilhada', args: "text" },
  { name: "preset", hint: "list | install <nome>", args: "text" },
  { name: "roster", hint: "o prestígio dos agentes" },
  { name: "boards", hint: "provedores de board e o ativo" },
  { name: "tracker", hint: "estado da integração com o tracker" },
  { name: "improve", hint: '<agente> "<tarefa>" evolui o prompt', args: "agent" },
  { name: "protecao", hint: "o que o guardião bloqueou, liberou e deixou com você" },
  { name: "connect", hint: "wizard de conexão" },
  { name: "restart", hint: "atualiza o harness, se houver versão nova, e reabre o painel" },
  { name: "doctor", hint: "atualiza, verifica e conserta o que for seguro (--dry-run só mostra)" },
];

export interface CompletionSource {
  files: string[];
  agents: string[];
  models?: Record<string, string[]>;
}

export interface Suggestion {
  value: string;
  hint: string;
}

export interface Completion {
  from: number;
  items: Suggestion[];
}

const MAX_ITEMS = 8;

export function slashCommand(text: string): string | undefined {
  const line = text.trim();
  const name = /^\/([a-z]+)(?:\s|$)/.exec(line)?.[1];
  return name && SLASH_COMMANDS.some((c) => c.name === name) ? line.slice(1) : undefined;
}

function rankModels(models: string[], term: string): string[] {
  const wanted = term.toLowerCase();
  const matching = models.filter((model) => model.toLowerCase().includes(wanted));
  return matching.includes(term) ? [] : matching;
}

function rankFiles(files: string[], term: string): string[] {
  const t = term.toLowerCase();
  const score = (f: string) => {
    const path = f.toLowerCase();
    const base = path.slice(path.lastIndexOf("/") + 1);
    return base.startsWith(t) ? 0 : base.includes(t) ? 1 : path.includes(t) ? 2 : 3;
  };
  return files
    .map((f) => ({ f, s: score(f) }))
    .filter((x) => x.s < 3)
    .sort((a, b) => a.s - b.s || a.f.length - b.f.length || a.f.localeCompare(b.f))
    .slice(0, MAX_ITEMS)
    .map((x) => x.f);
}

export function completionAt(text: string, cursor: number | undefined, source: CompletionSource): Completion | undefined {
  const before = [...text].slice(0, cursor).join("");
  const found = (from: number, items: Suggestion[]) => (items.length ? { from: [...before.slice(0, from)].length, items } : undefined);

  const slash = /^\/([a-z]*)$/i.exec(before);
  if (slash) return found(0, SLASH_COMMANDS.filter((c) => c.name.startsWith(slash[1].toLowerCase())).map((c) => ({ value: `/${c.name}${c.args ? " " : ""}`, hint: c.hint })));

  const agent = /^\/([a-z]+)\s+(\S*)$/.exec(before);
  if (agent && SLASH_COMMANDS.find((c) => c.name === agent[1])?.args === "agent")
    return found(before.length - agent[2].length, source.agents.filter((a) => a.startsWith(agent[2])).map((a) => ({ value: `${a} `, hint: "agente" })));

  const model = /^\/model\s+(\S+)\s+(\S*)$/.exec(before);
  if (model) return found(before.length - model[2].length, rankModels([DEFAULT_WORD, ...(source.models?.[model[1]] ?? [])], model[2]).map((value) => ({ value, hint: value === DEFAULT_WORD ? "o do provedor" : "modelo" })));

  const at = /(?:^|\s)@(\S*)$/.exec(before);
  if (at) return found(before.length - at[1].length - 1, rankFiles(source.files, at[1]).map((f) => ({ value: `@${f} `, hint: "" })));
  return undefined;
}

export function acceptSuggestion(text: string, cursor: number | undefined, completion: Completion, index: number): { text: string; cursor: number } {
  const chars = [...text];
  const value = [...completion.items[index].value];
  return { text: [...chars.slice(0, completion.from), ...value, ...chars.slice(cursor ?? chars.length)].join(""), cursor: completion.from + value.length };
}

export function completionLines(completion: Completion, index: number, width: number, rows: number): string[] {
  const from = Math.max(0, Math.min(index - rows + 1, completion.items.length - rows));
  return completion.items.slice(from, from + rows).map((item, i) => {
    const at = from + i === index;
    const line = truncateVisible(`${at ? "❯" : " "} ${padEndVisible(accent(item.value.trim()), 14)}  ${muted(item.hint)}`, width);
    return at ? selectedStyle(line) : line;
  });
}
