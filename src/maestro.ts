import { maskSecrets } from "./secrets.js";
import { parseQuestions, stripQuestions, type QuestionActions } from "./questions.js";
import { COORDINATOR } from "./coordinator.js";
import { rememberLimits } from "./usage.js";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { CARD_FACTS_LEGEND, cardFactsLine, type CardFacts } from "./card-facts.js";
import { fmtDay } from "./epics.js";
import type { EpicProgress } from "./epics.js";
import type { HarnessRun } from "./contract.js";
import type { TranscriptEvent } from "./transcript.js";
import { runOutcome, type Provider, type RunRecord, TIMED_OUT_EXIT } from "./types.js";

export interface MaestroAction {
  agent: string;
  epic?: string;
  card?: string;
  dir?: string;
  id?: string;
  after?: string[];
  task: string;
}

export function excerpt(text: string, max: number): string {
  const clean = text.trim() || "(sem texto)";
  const head = Math.floor(max * 0.6);
  return clean.length <= max ? clean : `${clean.slice(0, head)}\n[… ${clean.length - max} caracteres cortados …]\n${clean.slice(head - max)}`;
}

export const DEFAULT_AUTO_STEPS = 5;

export function agentDoneMessage(r: RunRecord, extra?: string): string {
  const how = runOutcome(r) === "ok" ? "terminou" : r.exitCode === TIMED_OUT_EXIT ? "foi cortado pelo prazo, sem concluir," : `falhou (exit ${r.exitCode})`;
  return [
    `[aviso automático do harness, não é o usuário] O agente ${r.agent} ${how} no ${r.card ?? r.epic ?? "trabalho sem épico"}, em ${Math.round(r.durationMs / 1000)}s. O que ele respondeu:`,
    excerpt(r.output, 4_000),
    ...(extra ? [extra] : []),
    ``,
    `Diga em poucas linhas o que esse resultado muda e dê o próximo passo da entrega: despache agora, se o seu papel permite. Se depender do usuário, faça uma pergunta só, com [[pergunta: …]], e não despache.`,
  ].join("\n");
}

export function resolveTarget(action: MaestroAction, epics: EpicProgress[] = []): MaestroAction {
  const parent = (key?: string) => epics.find((e) => e.open?.some((c) => c.key === key))?.epic.key;
  if (!action.card && parent(action.epic)) return { ...action, epic: parent(action.epic), card: action.epic };
  return { ...action, epic: action.epic ?? parent(action.card) };
}

export function workdirFor(action: MaestroAction, dirs: Record<string, string>): string | undefined {
  return action.dir ?? dirs[action.card ?? ""] ?? dirs[action.epic ?? ""];
}

export function buildMaestroContext(data: {
  epics?: EpicProgress[];
  records: RunRecord[];
  v2runs?: HarnessRun[];
  now?: number;
  cards?: CardFacts;
  board?: string;
  org?: string;
  unread?: string[];
}): string {
  const now = data.now ?? Date.now();
  const { cards } = data;
  const lines: string[] = [`AGORA: ${new Date(now).toLocaleString("pt-BR")}`, ...(data.board ? [`QUADRO CONECTADO: ${data.board}. É o único em uso: card de outro projeto é histórico, não pendência.`] : []), ...(data.org ? [`ORGANIZAÇÃO NO GITHUB: ${data.org}. Não mexa em repositório nem em PR de outra.`] : []), ``, `ÉPICOS EM ANDAMENTO (embaixo de cada um, os cards ainda abertos):`, ...(cards ? [CARD_FACTS_LEGEND] : [])];
  if (data.epics?.length) {
    for (const { epic, childrenTotal, childrenDone, open, eta } of data.epics) {
      lines.push(
        `- ${epic.key} · ${epic.status} · ${childrenTotal ? `${childrenDone}/${childrenTotal} filhas` : `${epic.type} sem filhas: o trabalho é nele mesmo, despache com epico=${epic.key}`} · início ${fmtDay(epic.created)} · ETA ${fmtDay(eta)}${epic.duedate ? ` · prazo ${fmtDay(epic.duedate)}` : ""} · ${epic.summary}`,
      );
      if (cards) lines.push(`    ${cardFactsLine(epic, data.records, cards, now)}`);
      for (const child of open ?? []) {
        lines.push(`    - ${child.key} · ${child.status} · ${child.summary.slice(0, 110)}`);
        if (cards) lines.push(`        ${cardFactsLine(child, data.records, cards, now)}`);
      }
    }
  } else if (!data.unread?.length) {
    lines.push(data.board ? "- nenhum aberto neste recorte. O quadro está conectado e respondeu: não é falha nem falta arquivo. Para mudar o projeto, a pessoa digita /connect, escolhe Quadro e aperta m." : "- nenhum quadro conectado: a pessoa digita /connect e escolhe Quadro.");
  }
  for (const what of data.unread ?? []) lines.push(`- não consultado: ${what}`);
  const running = data.records.filter((r) => r.status === "running" && !r.orphan);
  lines.push(``, `AGENTES TRABALHANDO AGORA: ${running.length}`);
  for (const r of running) lines.push(`- ${r.agent} via ${r.provider} · épico ${r.epic ?? "—"}${r.card ? ` · card ${r.card}` : ""} · há ${Math.round((now - Date.parse(r.startedAt)) / 1000)}s · ${r.task}`);
  const recent = [...data.records].filter((r) => r.status !== "running").slice(-5).reverse();
  if (recent.length) {
    lines.push(``, `RUNS RECENTES:`);
    for (const r of recent) lines.push(`- ${r.agent} via ${r.provider} · ${{ ok: "ok", cancelled: "cancelado pelo usuário", failed: `exit ${r.exitCode}`, running: "rodando" }[runOutcome(r)]} · épico ${r.epic ?? "—"}${r.card ? ` · card ${r.card}` : ""} · ${r.task.slice(0, 80)}`, `    veredito: ${r.verdict ?? "não registrado"} · worktree: ${r.cwd ?? "não registrada"} · resumo: ${r.summary === undefined ? "não registrado" : r.summary || "sem texto"}`);
    lines.push(``, `O QUE OS ÚLTIMOS AGENTES RESPONDERAM:`);
    for (const r of recent.slice(0, 3)) lines.push(`--- ${r.agent} · ${r.card ?? r.epic ?? "—"} · ${r.startedAt}`, excerpt(r.output, 1_500));
  }
  const v2active = (data.v2runs ?? []).filter((r) => !["done", "failed"].includes(r.state)).slice(0, 5);
  if (v2active.length) {
    lines.push(``, `RUNS V2 ATIVOS (pipeline com aprovação):`);
    for (const r of v2active) lines.push(`- ${r.itemKey} · ${r.state} · tentativa ${r.attempt}/${r.maxAttempts} · ${r.title}`);
  }
  return lines.join("\n");
}

export const MAX_DISPATCHES = 12;

export function agentsContext(names: string[], notes: string[] = []): string {
  return `\n\nAGENTES QUE VOCÊ PODE DESPACHAR (só estes nomes valem; no máximo ${MAX_DISPATCHES} despachos por resposta): ${names.join(", ") || "nenhum, então não emita despacho e diga isso ao usuário"}.${notes.map((note) => `\n- ${note}.`).join("")}`;
}

export async function runDispatches(actions: MaestroAction[], names: string[], start: (accepted: MaestroAction[]) => Promise<string | undefined | void>[]): Promise<string[]> {
  const accepted = actions.filter((a) => names.includes(a.agent)).slice(0, MAX_DISPATCHES);
  const births = start(accepted);
  for (const birth of births) birth.catch(() => {});
  return Promise.all(
    actions.map(async (action) => {
      const target = action.card ?? action.epic;
      const who = `**${action.agent}**${target ? ` no ${target}` : ""}`;
      if (!names.includes(action.agent)) return `- ⚠ não despachei ${who}: esse agente não existe neste harness. Disponíveis: ${names.join(", ") || "nenhum"}.`;
      if (!accepted.includes(action)) return `- ⚠ não despachei ${who}: o limite é de ${MAX_DISPATCHES} por resposta. Peça de novo quando um terminar.`;
      try {
        const waiting = await births[accepted.indexOf(action)];
        return `- ${waiting ? `⏳ ${who} ${waiting}` : `▶ despachei ${who}`}: ${action.task.replace(/\s+/g, " ").slice(0, 160)}${action.task.length > 160 ? "…" : ""}`;
      } catch (err) {
        return `- ⚠ ${who} não começou: ${(err as Error).message}`;
      }
    }),
  );
}

const DISPATCH_OPEN = /\[\[dispatch:\s*/g;

function findDispatches(reply: string): { start: number; end: number; body: string }[] {
  const opens = [...reply.matchAll(DISPATCH_OPEN)];
  return opens.flatMap((open, i) => {
    const from = open.index + open[0].length;
    const block = reply.slice(from, opens[i + 1]?.index);
    const closes = [...block.matchAll(/\]\](?!\])/g)].map((m) => m.index);
    if (!closes.length) return [];
    const lineEnd = block.indexOf("\n", closes[0]);
    const balanced = (body: string) => body.split("[").length === body.split("]").length;
    const close = closes.find((at) => (lineEnd < 0 || at < lineEnd) && balanced(block.slice(0, at))) ?? closes[0];
    return [{ start: open.index, end: from + close + 2, body: block.slice(0, close) }];
  });
}

function parseFields(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const task = /(?:^|,)\s*tarefa\s*=/.exec(body);
  const head = task ? body.slice(0, task.index) : body;
  const marks = [...head.matchAll(/(?:^|,)\s*(id|agente|epico|card|pasta|depois)\s*=/g)];
  marks.forEach((m, i) => (out[m[1]] ??= head.slice(m.index + m[0].length, marks[i + 1]?.index).split(",")[0].trim()));
  if (!task) return out;
  let text = body.slice(task.index + task[0].length);
  for (let tail = /,\s*(agente|epico|card)\s*=\s*([^\s,]+)\s*$/.exec(text); tail && !(tail[1] in out); tail = /,\s*(agente|epico|card)\s*=\s*([^\s,]+)\s*$/.exec(text)) {
    out[tail[1]] = tail[2];
    text = text.slice(0, tail.index);
  }
  return { ...out, tarefa: text.trim() };
}

export function parseMaestroActions(reply: string): MaestroAction[] {
  return findDispatches(reply).flatMap(({ body }) => {
    const { id, agente, epico, card, pasta, depois, tarefa } = parseFields(body);
    return agente && tarefa ? [{ agent: agente, epic: epico || undefined, ...(card ? { card } : {}), ...(pasta ? { dir: pasta } : {}), ...(id ? { id } : {}), ...(depois ? { after: depois.split("+").map((d) => d.trim()).filter(Boolean) } : {}), task: tarefa }] : [];
  });
}

const IDEIA_RE = /\[\[ideia:\s*([^\]|]+)(?:\|\s*([^\]]+))?\]\]/g;

export interface IdeiaAction {
  titulo: string;
  observacao: string;
}

export function parseIdeiaActions(reply: string): IdeiaAction[] {
  const out: IdeiaAction[] = [];
  for (const match of reply.matchAll(IDEIA_RE)) out.push({ titulo: match[1].trim(), observacao: (match[2] ?? "").trim() });
  return out;
}

const CANCEL_RE = /\[\[cancelar:\s*([^\]]*)\]\]/g;

export interface CancelAction {
  id: string;
  epic?: string;
  reason: string;
}

export function parseCancelActions(reply: string): CancelAction[] {
  return [...reply.matchAll(CANCEL_RE)].flatMap((match) => {
    const motivo = /(?:^|,)\s*motivo\s*=/.exec(match[1]);
    const head = motivo ? match[1].slice(0, motivo.index) : match[1];
    const field = (name: string) => new RegExp(`(?:^|,)\\s*${name}\\s*=\\s*([^,]*)`).exec(head)?.[1].trim() || undefined;
    const id = field("id");
    return id ? [{ id, epic: field("epico"), reason: motivo ? match[1].slice(motivo.index + motivo[0].length).trim() : "" }] : [];
  });
}

export const stripActions = (reply: string): string =>
  findDispatches(reply)
    .reduceRight((text, { start, end }) => text.slice(0, start) + text.slice(end), reply)
    .replace(IDEIA_RE, "")
    .replace(CANCEL_RE, "")
    .trim();

export const ASK_PROTOCOL = `O que é operacional você decide, registra em uma linha e segue: ferramenta, navegador, sistema, ambiente de teste, diagnóstico só leitura fora de produção, repetir uma tentativa, ordem do trabalho. Autorização já dada vale para casos iguais, com o mesmo risco: não peça de novo por card nem por rodada. Ao usuário só vai o que é importante: o que não dá para desfazer, produção, merge, dado real, credencial, permissão, gasto, regra de negócio, o que o cliente vê, mudança do escopo pedido e trabalho sem commit de outro dono. Para isso, com a sua recomendação, emita [[pergunta: <a pergunta, respondível com sim ou não> | <KEY do card>]]: é o que põe a pergunta na aba Atenção; escrita só no texto, ela se perde.`;
const IDEA_PROTOCOL = `Se surgir uma ideia que vale guardar (melhoria observada, não tarefa imediata), emita [[ideia: <título> | <observação com a evidência>]] — o harness registra no IDEIAS.md.`;
const CANCEL_PROTOCOL = `Se um despacho que ainda espera a vez não deve mais rodar, emita [[cancelar: id=<id do despacho>, epico=<KEY do épico>, motivo=<por quê>]]: ele e tudo o que depende dele (depois=) saem da fila; o que já está rodando não é cancelado assim.`;
const WORK_PROTOCOL = `Se a ação certa for despachar trabalho, emita ao final uma linha por despacho no formato EXATO: [[dispatch: id=<nome curto da parte>, agente=<nome>, epico=<KEY do épico>, card=<KEY da filha aberta>, pasta=<caminho absoluto da worktree, quando não for a pasta padrão>, depois=<ids separados por +>, tarefa=<o que fazer>]] — o harness executa e registra. DISTRIBUA O TRABALHO: em vez de um agente por vez, monte o plano inteiro numa resposta. (1) Cards independentes andam em paralelo. (2) Um card com partes separáveis (API e painel, correção e investigação, duas revisões de ângulos diferentes) vira vários despachos com o mesmo card, cada um com id, dono e limite de arquivos ditos na tarefa. (3) O que depende de outro leva depois=, por exemplo revisor com depois=api+painel e qa com depois=revisao; ele começa sozinho e recebe o resultado dos anteriores. (4) Dois agentes nunca mexem na mesma pasta juntos: na mesma pasta o harness os põe em sequência, então paralelo de verdade pede pastas diferentes. (5) Não divida o que é pequeno ou que mexe nos mesmos arquivos: um agente só é mais barato e mais seguro. Omita id, pasta e depois quando não precisar. ${CANCEL_PROTOCOL} Todo trabalho de uma filha leva o card dela. Quando o agente terminar, o resultado volta para você sozinho: não peça para o usuário colar parecer nem avisar. Sem despacho necessário, não emita a linha.`;

export const DISPATCH_PROTOCOL = `${WORK_PROTOCOL} ${ASK_PROTOCOL} ${IDEA_PROTOCOL}`;

export const CTO_PROTOCOL = `Você é o CTO: cada épico tem um coordenador sênior, que responde a você e comanda o time dele. Para mover um épico, emita ao final UMA linha por épico no formato EXATO: [[dispatch: agente=${COORDINATOR}, epico=<KEY do épico>, tarefa=<objetivo, prioridade entre os cards, limites e o que você quer ver provado>]]. Vários épicos podem andar ao mesmo tempo. Não escolha dev, revisor nem qa: quem divide, sequencia e revisa é o coordenador, e o relatório dele volta para você sozinho quando o épico precisar de decisão ou terminar a rodada. Nunca cobre notícia de quem está trabalhando no retrato. Agente direto, sem coordenador, só para trabalho sem épico. ${CANCEL_PROTOCOL} ${ASK_PROTOCOL} ${IDEA_PROTOCOL}`;

export function coordinatorBrief(epic: string, order: string, context: string): string {
  return [
    `Você coordena o épico ${epic}. Você responde ao Maestro; o time responde a você. Não escreve código: divide, despacha, confere o que voltou e decide o próximo passo. Trate só deste épico.`,
    ``,
    `=== RETRATO DO ÉPICO ===`,
    context,
    ``,
    `=== ORDEM ===`,
    order,
    ``,
    `=== COMO DISTRIBUIR ===`,
    `${WORK_PROTOCOL} ${ASK_PROTOCOL}`,
    `Toda entrega de código passa por revisão de outro agente, e a revisão leva depois= da entrega. Quando não houver mais o que despachar, a sua resposta é o relatório ao Maestro, em até 12 linhas: o que ficou pronto e a prova, o que falta, o que trava e de quem depende. Não emita despacho junto com o relatório final.`,
  ].join("\n");
}

export async function askMaestro(
  message: string,
  history: { role: "user" | "maestro"; text: string }[],
  context: string,
  deps: { provider: Provider; agentPrompt: string; skills: string[]; onEvents?: (events: TranscriptEvent[]) => void; protocol?: string; mcp?: import("./mcp.js").McpAccess; takeover?: boolean; model?: string; effort?: string },
): Promise<{ reply: string; actions: MaestroAction[]; cancels: CancelAction[]; ideias: IdeiaAction[]; questions: QuestionActions }> {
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
    `Responda como o Maestro: curto, direto, com os dados do retrato (nunca invente número que não está nele). ${deps.protocol ?? DISPATCH_PROTOCOL}`,
  ].join("\n");
  const result = await deps.provider.run({ prompt, model: deps.model, effort: deps.effort, cwd: process.cwd(), onEvents: deps.onEvents, mcp: deps.mcp, takeover: deps.takeover });
  rememberLimits(deps.provider.id, result.limits);
  if (result.exitCode !== 0) throw new Error(`o provedor do Maestro respondeu exit ${result.exitCode}: ${result.text.slice(0, 200)}`);
  return { reply: stripQuestions(stripActions(result.text)), questions: parseQuestions(result.text), actions: parseMaestroActions(result.text), cancels: parseCancelActions(result.text), ideias: parseIdeiaActions(result.text) };
}

export async function logMaestro(path: string, entry: { role: "user" | "maestro"; text: string }): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, maskSecrets(JSON.stringify({ ts: new Date().toISOString(), ...entry })) + "\n");
}
