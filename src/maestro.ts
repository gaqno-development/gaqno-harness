import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fmtDay } from "./epics.js";
import type { EpicProgress } from "./epics.js";
import type { HarnessRun } from "./contract.js";
import type { Provider, RunRecord } from "./types.js";

/**
 * O Maestro: a camada de conversa ACIMA do board. Gere e acompanha
 * todos os épicos — recebe, a cada mensagem, o retrato vivo do board
 * (épicos, progresso, início, ETA, agentes trabalhando, runs v2) e
 * responde no contexto. Pode AGIR: quando decide despachar, emite
 * [[dispatch: agente=<nome>, epico=<KEY>, tarefa=<texto>]] e o
 * harness executa pelo caminho normal de dispatch (registrado).
 */
export interface MaestroAction {
  agent: string;
  epic?: string;
  task: string;
}

export function buildMaestroContext(data: {
  epics?: EpicProgress[];
  records: RunRecord[];
  v2runs?: HarnessRun[];
  now?: number;
}): string {
  const now = data.now ?? Date.now();
  const lines: string[] = [`AGORA: ${new Date(now).toLocaleString("pt-BR")}`, ``, `ÉPICOS EM ANDAMENTO:`];
  if (data.epics?.length) {
    for (const { epic, childrenTotal, childrenDone, eta } of data.epics) {
      lines.push(
        `- ${epic.key} · ${epic.status} · ${childrenDone}/${childrenTotal} filhas · início ${fmtDay(epic.created)} · ETA ${fmtDay(eta)}${epic.duedate ? ` · prazo ${fmtDay(epic.duedate)}` : ""} · ${epic.summary}`,
      );
    }
  } else {
    lines.push("- (tracker não conectado ou sem épicos)");
  }
  const running = data.records.filter((r) => r.status === "running");
  lines.push(``, `AGENTES TRABALHANDO AGORA: ${running.length}`);
  for (const r of running) lines.push(`- ${r.agent} via ${r.provider} · épico ${r.epic ?? "—"} · há ${Math.round((now - Date.parse(r.startedAt)) / 1000)}s · ${r.task}`);
  const recent = [...data.records].filter((r) => r.status !== "running").slice(-5).reverse();
  if (recent.length) {
    lines.push(``, `RUNS RECENTES:`);
    for (const r of recent) lines.push(`- ${r.agent} via ${r.provider} · ${r.exitCode === 0 ? "ok" : `exit ${r.exitCode}`} · épico ${r.epic ?? "—"} · ${r.task.slice(0, 80)}`);
  }
  const v2active = (data.v2runs ?? []).filter((r) => !["done", "failed"].includes(r.state)).slice(0, 5);
  if (v2active.length) {
    lines.push(``, `RUNS V2 ATIVOS (pipeline com aprovação):`);
    for (const r of v2active) lines.push(`- ${r.itemKey} · ${r.state} · tentativa ${r.attempt}/${r.maxAttempts} · ${r.title}`);
  }
  return lines.join("\n");
}

const ACTION_RE = /\[\[dispatch:\s*([^\]]+)\]\]/g;

export function parseMaestroActions(reply: string): MaestroAction[] {
  const actions: MaestroAction[] = [];
  for (const match of reply.matchAll(ACTION_RE)) {
    const parts = Object.fromEntries(
      match[1].split(",").map((kv) => {
        const i = kv.indexOf("=");
        return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
      }),
    );
    if (parts.agente && parts.tarefa) actions.push({ agent: parts.agente, epic: parts.epico || undefined, task: parts.tarefa });
  }
  return actions;
}

const IDEIA_RE = /\[\[ideia:\s*([^\]|]+)(?:\|\s*([^\]]+))?\]\]/g;

export interface IdeiaAction {
  titulo: string;
  observacao: string;
}

/** Ideias que o Maestro decidiu registrar na conversa: [[ideia: <título> | <observação>]]. */
export function parseIdeiaActions(reply: string): IdeiaAction[] {
  const out: IdeiaAction[] = [];
  for (const match of reply.matchAll(IDEIA_RE)) out.push({ titulo: match[1].trim(), observacao: (match[2] ?? "").trim() });
  return out;
}

export const stripActions = (reply: string): string => reply.replace(ACTION_RE, "").replace(IDEIA_RE, "").trim();

export async function askMaestro(
  message: string,
  history: { role: "user" | "maestro"; text: string }[],
  context: string,
  deps: { provider: Provider; agentPrompt: string; skills: string[] },
): Promise<{ reply: string; actions: MaestroAction[]; ideias: IdeiaAction[] }> {
  const historyText = history
    .slice(-6)
    .map((h) => `${h.role === "user" ? "USUÁRIO" : "MAESTRO"}: ${h.text}`)
    .join("\n");
  const prompt = [
    deps.agentPrompt,
    ...deps.skills,
    ``,
    `=== RETRATO VIVO DO BOARD ===`,
    context,
    historyText ? `\n=== CONVERSA ATÉ AQUI ===\n${historyText}` : "",
    ``,
    `USUÁRIO: ${message}`,
    ``,
    `Responda como o Maestro: curto, direto, com os dados do retrato (nunca invente número que não está nele). Se a ação certa for despachar trabalho, emita ao final uma linha por despacho no formato EXATO: [[dispatch: agente=<nome>, epico=<KEY>, tarefa=<o que fazer>]] — o harness executa e registra. Sem despacho necessário, não emita a linha. Se surgir uma ideia que vale guardar (melhoria observada, não tarefa imediata), emita [[ideia: <título> | <observação com a evidência>]] — o harness registra no IDEIAS.md.`,
  ].join("\n");
  const result = await deps.provider.run({ prompt, cwd: process.cwd() });
  if (result.exitCode !== 0) throw new Error(`o provedor do Maestro respondeu exit ${result.exitCode}: ${result.text.slice(0, 200)}`);
  return { reply: stripActions(result.text), actions: parseMaestroActions(result.text), ideias: parseIdeiaActions(result.text) };
}

/** Log append-only da conversa com o Maestro (.harness/maestro.jsonl). */
export async function logMaestro(path: string, entry: { role: "user" | "maestro"; text: string }): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
}
