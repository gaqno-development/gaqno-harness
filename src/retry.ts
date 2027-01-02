import { runOutcome, STEP_TIMEOUT_MS, TIMED_OUT_EXIT, type RunRecord } from "./types.js";

/** Quantas vezes um agente que não concluiu é retomado antes de o problema subir. */
export const DEFAULT_RETRIES = 5;
export const RETRY_DELAY_MS = 60_000;

/** Sem cota (ou sem login), tentar de novo a cada minuto só gasta tentativa: outro provider assume. */
const NO_QUOTA = /(hit|reached|exceeded|exhausted) (your|the) [\w\s-]{0,24}(limit|quota)|usage limit|insufficient[_ ](quota|credits|balance)|credit balance|quota (has been |was |is )?(exceeded|exhausted|reached)|RESOURCE_EXHAUSTED|provider\.auth\b|authentication required/i;

/** O provedor não tem o modelo pedido: repetir dá no mesmo até alguém mudar a configuração. */
const NO_MODEL = /model .{0,80}not found|não tem o modelo/i;

export interface RetryDeps {
  max: number;
  delayMs?: number;
  /** Acabou a cota: quando tentar de novo (já, se outro provider atende). undefined desiste. */
  nextQuota?: (last: RunRecord) => Promise<number | undefined>;
  /** Só a falta de cota é retomada; outra falha volta na hora para quem decide. */
  quotaOnly?: boolean;
  /** Retoma a conversa do run; lança se o provider não souber retomar. */
  resume: (last: RunRecord, message: string) => Promise<RunRecord>;
  /** Marca (ou limpa) no run que ele vai ser retomado, para a tela mostrar. */
  mark: (last: RunRecord, retry: RunRecord["retry"]) => Promise<void>;
  /** A pessoa já continuou esta conversa, ou cancelou a espera. */
  taken: (last: RunRecord) => Promise<boolean>;
}

export function retryMessage(last: RunRecord): string {
  const why = outOfQuota(last)
    ? "Você parou porque o limite de uso do plano acabou, não por erro. Já dá para seguir."
    : last.exitCode === TIMED_OUT_EXIT
      ? `Você foi interrompido pelo prazo de ${STEP_TIMEOUT_MS / 60_000} minutos por rodada, não por erro. Comando demorado: rode em partes ou em segundo plano, e grave o que já está pronto.`
      : `A rodada anterior caiu (exit ${last.exitCode}).`;
  return `[aviso automático do harness, não é o usuário] ${why} Confira o que já foi feito e continue de onde parou, sem recomeçar. Se algo impede de concluir, diga o que é.`;
}

export const saysNoQuota = (text: string): boolean => NO_QUOTA.test(text.slice(-600));
/** Parou porque o plano do provider acabou, não por erro do trabalho. */
export const outOfQuota = (r: RunRecord): boolean => runOutcome(r) === "failed" && saysNoQuota(r.output);
const POLL_MS = 15_000;

/** Retoma quem não concluiu até ele concluir ou as tentativas acabarem. Devolve o último run. */
export async function withRetries(first: RunRecord, deps: RetryDeps): Promise<RunRecord> {
  const delay = deps.delayMs ?? RETRY_DELAY_MS;
  let last = first;
  for (let n = 1; n <= deps.max && runOutcome(last) === "failed"; n++) {
    const quota = outOfQuota(last);
    if (!quota && (deps.quotaOnly || NO_MODEL.test(last.output.slice(-600)))) break;
    const at = quota ? await deps.nextQuota?.(last) : Date.now() + delay;
    if (at === undefined) break;
    await deps.mark(last, { at, n, max: deps.max });
    // Em fatias: a espera pela cota dura horas, a máquina pode dormir no meio e a pessoa pode cancelar.
    do {
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(POLL_MS, at - Date.now()))));
      // Cancelado: a conversa agora é da pessoa, e ninguém decide por cima.
      if (await deps.taken(last)) return { ...last, status: "cancelled", cancelled: true };
    } while (Date.now() < at);
    await deps.mark(last, undefined);
    try {
      last = await deps.resume(last, retryMessage(last));
    } catch (err) {
      return { ...last, output: `${last.output}\n[não deu para retomar: ${(err as Error).message}]` };
    }
  }
  return last;
}
