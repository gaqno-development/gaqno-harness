import { join } from "node:path";
import { excerpt } from "./maestro.js";
import { outOfQuota } from "./retry.js";
import { latestLimits } from "./usage.js";
import { runOutcome, type PlanLimits, type Provider, type RunRecord } from "./types.js";

/** Sem a hora em que a cota volta, quanto esperar antes de tentar o provider de novo. */
const BLIND_WAIT_MS = 30 * 60_000;
/** Além disto (a cota da semana acabou, por exemplo), esperar calado não ajuda: a falha sobe para a pessoa. */
export const MAX_QUOTA_WAIT_MS = 6 * 60 * 60_000;
/** Folga depois da hora anunciada, para não bater no limite que está zerando. */
const SLACK_MS = 30_000;
/** Fração de qualquer janela do plano a partir da qual despachos novos procuram outro provider. */
export const QUOTA_SOFT_LIMIT = 0.8;

const endOf = (r: RunRecord): number => Date.parse(r.updatedAt ?? r.startedAt);

/** Até quando o provider está sem cota; undefined se, pelo que se sabe, ele atende. */
export function quotaUntil(provider: string, records: RunRecord[], now: number): number | undefined {
  const last = records.filter((r) => r.provider === provider && r.status !== "running").reduce<RunRecord | undefined>((a, b) => (a && endOf(a) > endOf(b) ? a : b), undefined);
  const limits = latestLimits(records, now).get(provider);
  // Atendeu depois da última medição: o plano cobre o excedente.
  if (last && runOutcome(last) === "ok" && endOf(last) >= (limits?.at ?? 0)) return undefined;
  const full = (limits?.windows ?? []).filter((w) => w.used >= 1).map((w) => w.resetsAt);
  if (full.length) return Math.max(...full);
  const blind = last && outOfQuota(last) && !last.limits?.windows.some((w) => w.used >= 1) ? endOf(last) + BLIND_WAIT_MS : 0;
  return blind > now ? blind : undefined;
}

/** As janelas medidas em que o provider já passou do limite suave; janela que zerou não conta. */
export function overSoftLimit(provider: string, records: RunRecord[], now: number): PlanLimits["windows"] {
  return (latestLimits(records, now).get(provider)?.windows ?? []).filter((w) => w.used >= QUOTA_SOFT_LIMIT);
}

export interface FailoverDeps {
  /** Todos os providers conhecidos, na ordem em que assumem. */
  providers: Provider[];
  records: RunRecord[];
  now: number;
  /** Providers que acabaram de recusar por cota. */
  skip?: string[];
  /** Mensagem nova numa conversa que terminou: fica no provider até a cota acabar, sem o limite suave. */
  continuing?: boolean;
}

/** Quem pode fazer o trabalho: o provider do agente e, se ele mexe na máquina, os outros conectados que também mexem. */
async function candidates(own: Provider, deps: FailoverDeps): Promise<Provider[]> {
  if (!own.handsOn || process.env.HARNESS_FALLBACK === "0") return [own];
  const others = deps.providers.filter((p) => p.id !== own.id && p.handsOn);
  const ready = await Promise.all(others.map((p) => p.available().then((a) => a.ok, () => false)));
  return [own, ...others.filter((_, i) => ready[i])];
}

/**
 * O provider do agente, se tem cota e está abaixo do limite suave (ou se a conversa continua); senão, o primeiro
 * conectado abaixo do limite; senão, o primeiro que ainda tem cota. undefined: todos sem cota. Recalculado a cada despacho, sem estado.
 */
export async function pickProvider(own: Provider, deps: FailoverDeps): Promise<Provider | undefined> {
  const withQuota = (await candidates(own, deps)).filter((p) => !deps.skip?.includes(p.id) && quotaUntil(p.id, deps.records, deps.now) === undefined);
  return withQuota.find((p) => (deps.continuing && p.id === own.id) || !overSoftLimit(p.id, deps.records, deps.now).length) ?? withQuota[0];
}

/** Quando tentar de novo: já, se alguém tem cota; na primeira que voltar, se não. undefined: longe demais. */
export async function nextTry(own: Provider, deps: FailoverDeps): Promise<number | undefined> {
  const resets = (await candidates(own, deps)).map((p) => quotaUntil(p.id, deps.records, deps.now));
  if (resets.includes(undefined)) return deps.now;
  const at = Math.min(...(resets as number[])) + SLACK_MS;
  return at - deps.now > MAX_QUOTA_WAIT_MS ? undefined : at;
}

/** O que outro modelo precisa para seguir uma conversa que não é dele. */
/** Por que outra conversa segue o trabalho. */
export type HandoffReason = "takeover" | "returning" | "restart";

const OPENING: Record<HandoffReason, string> = {
  takeover: "Você assume um trabalho já começado: o modelo anterior ficou sem limite de uso. Confira o que já existe e continue de onde parou, sem recomeçar. Seu papel é só o desta mensagem, mesmo que as instruções da pasta deem outro nome a você.",
  returning: "Enquanto você estava sem limite de uso, outro modelo seguiu este trabalho. Parta do que ele deixou.",
  restart: "Você já conduzia este trabalho, e a conversa anterior foi encerrada para não carregar o histórico inteiro. Abaixo está o que importa dela. Continue de onde parou, sem refazer o que foi feito; decisão que não estiver aqui está no passo a passo gravado.",
};

export function handoff(runsDir: string, runs: RunRecord[], message: string, reason: HandoffReason = "takeover"): string {
  const returning = reason === "returning";
  // O que foi pedido e morreu sem resposta, por falta de cota.
  let answered = runs.length;
  while (answered > 0 && outOfQuota(runs[answered - 1])) answered--;
  const asked = runs.slice(Math.max(answered, returning ? 0 : 1)).map((r) => excerpt(r.task, 6_000));
  const said = runs.filter((r) => !outOfQuota(r) && r.output).slice(-5);
  return [
    OPENING[reason],
    ...(returning ? [] : [`TAREFA ORIGINAL:\n${runs[0].task}`]),
    ...(said.length ? [`O QUE JÁ FOI RESPONDIDO:\n${said.map((r) => `--- ${r.startedAt}, ${r.agent} via ${r.provider}\n${excerpt(r.output, 3_000)}`).join("\n")}`] : []),
    ...(asked.length ? [`PEDIDOS AINDA SEM RESPOSTA:\n${asked.join("\n---\n")}`] : []),
    `O passo a passo completo está em:\n${runs.slice(-5).map((r) => `- ${join(runsDir, `${r.id}.jsonl`)}`).join("\n")}`,
    `MENSAGEM DE AGORA:\n${message}`,
  ].join("\n\n");
}
