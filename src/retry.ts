import { runOutcome, STEP_TIMEOUT_MS, TIMED_OUT_EXIT, type RunRecord } from "./types.js";

/** Quantas vezes um agente que não concluiu é retomado antes de o problema subir. */
export const DEFAULT_RETRIES = 5;
export const RETRY_DELAY_MS = 60_000;

/** Sem cota, tentar de novo a cada minuto só gasta tentativa. */
const NO_QUOTA = /(hit|reached|exceeded) (your|the) [\w\s-]{0,24}limit|usage limit|insufficient_quota|credit balance/i;

export interface RetryDeps {
  max: number;
  delayMs?: number;
  /** Retoma a conversa do run; lança se o provider não souber retomar. */
  resume: (last: RunRecord, message: string) => Promise<RunRecord>;
  /** Marca (ou limpa) no run que ele vai ser retomado, para a tela mostrar. */
  mark: (last: RunRecord, retry: RunRecord["retry"]) => Promise<void>;
  /** A pessoa já continuou esta conversa por conta própria. */
  taken: (last: RunRecord) => Promise<boolean>;
}

export function retryMessage(last: RunRecord): string {
  const why =
    last.exitCode === TIMED_OUT_EXIT
      ? `Você foi interrompido pelo prazo de ${STEP_TIMEOUT_MS / 60_000} minutos por rodada, não por erro. Comando demorado: rode em partes ou em segundo plano, e grave o que já está pronto.`
      : `A rodada anterior caiu (exit ${last.exitCode}).`;
  return `[aviso automático do harness, não é o usuário] ${why} Confira o que já foi feito e continue de onde parou, sem recomeçar. Se algo impede de concluir, diga o que é.`;
}

export const canRetry = (r: RunRecord): boolean => runOutcome(r) === "failed" && !NO_QUOTA.test(r.output.slice(-600));

/** Retoma quem não concluiu até ele concluir ou as tentativas acabarem. Devolve o último run. */
export async function withRetries(first: RunRecord, deps: RetryDeps): Promise<RunRecord> {
  const delay = deps.delayMs ?? RETRY_DELAY_MS;
  let last = first;
  for (let n = 1; n <= deps.max && canRetry(last); n++) {
    await deps.mark(last, { at: Date.now() + delay, n, max: deps.max });
    await new Promise((resolve) => setTimeout(resolve, delay));
    await deps.mark(last, undefined);
    // Cancelado: a conversa agora é da pessoa, e ninguém decide por cima.
    if (await deps.taken(last)) return { ...last, status: "cancelled", cancelled: true };
    try {
      last = await deps.resume(last, retryMessage(last));
    } catch (err) {
      return { ...last, output: `${last.output}\n[não deu para retomar: ${(err as Error).message}]` };
    }
  }
  return last;
}
