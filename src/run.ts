import { writeRecord } from "./record-file.js";
import { parseLessons, saveLessons, stripLessons } from "./rolememory.js";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LiveHub } from "./live.js";
import { killSurvivor, processStart, stopAllChildren } from "./children.js";
import { openTranscript } from "./transcript.js";
import { runOutcome, type Provider, type RunRecord, type PlanLimits } from "./types.js";
import { deliverySummary, parseVerdict } from "./verdict.js";

/**
 * Execução com record: grava o run como "running", roda o provedor e
 * regrava como "done". É o único caminho de execução do CLI (run,
 * dispatch e improve passam por aqui), então todo run aparece no
 * board/TUI com progresso ao vivo e custo.
 *
 * Cancelamento: quem encerra o agente é sempre o processo dono do run.
 * Se o dono é este processo, `cancelRunById` usa o registro abaixo; se é
 * outro harness vivo, deixa um pedido (`<id>.cancel`) que o dono atende;
 * se o dono morreu, fecha o record e derruba o agente que sobrou.
 */
const liveRuns = new Map<string, { kill: () => void; cancelled: boolean; closing?: boolean; closed: Promise<void> }>();
let lastStart = 0;
const CANCEL_POLL_MS = 500;
const requestPath = (runsDir: string, id: string) => join(runsDir, `${id}.cancel`);

/** Quantos runs estão trabalhando neste processo (a TUI pergunta antes de sair). */
export const liveRunCount = (): number => liveRuns.size;

/** O fim do texto: num run ao vivo o que interessa é o mais novo. 500 linhas (V12), com teto de tamanho porque a TUI relê os records a cada segundo. */
const tail = (text: string): string => text.split("\n").slice(-500).join("\n").slice(-60_000);

/** O que a resposta final entregou. Run que falhou ou foi cancelado não chegou à resposta final, então não tem veredito. */
const delivery = (record: RunRecord): Pick<RunRecord, "verdict" | "summary"> => ({
  verdict: runOutcome(record) === "ok" ? parseVerdict(record.output) : "sem veredito",
  summary: deliverySummary(record.output),
});

export async function runAndRecord(
  runsDir: string,
  input: { agent: string; provider: Provider; model?: string; effort?: string; mode: RunRecord["mode"]; epic?: string; card?: string; task: string; prompt: string; cwd: string; pluginDirs?: string[]; mcp?: import("./mcp.js").McpAccess; takeover?: boolean; live?: LiveHub; resume?: string; continues?: string; onStart?: () => void; clean?: (text: string) => string; onRaw?: (text: string) => void },
): Promise<RunRecord> {
  if (input.live?.closed) throw new Error("a TUI foi encerrada: nenhum agente novo é iniciado");
  // Dois agentes iguais podem nascer no mesmo milissegundo; o id é o nome do arquivo, então cada um pega o seu.
  lastStart = Math.max(Date.now(), lastStart + 1);
  const startedAt = new Date(lastStart);
  const clean = (text: string) => stripLessons(input.clean ? input.clean(text) : text);
  const record: RunRecord = {
    id: `${startedAt.toISOString().replace(/[:.]/g, "-")}-${input.agent}`,
    agent: input.agent,
    provider: input.provider.id,
    model: input.model,
    effort: input.effort,
    mode: input.mode,
    epic: input.epic,
    card: input.card,
    task: input.task,
    sessionId: input.resume,
    continues: input.continues,
    takeover: input.takeover || undefined,
    cwd: input.cwd,
    startedAt: startedAt.toISOString(),
    updatedAt: startedAt.toISOString(),
    durationMs: 0,
    exitCode: 0,
    output: "",
    status: "running",
    pid: process.pid,
    pidStart: processStart(process.pid),
  };
  await mkdir(runsDir, { recursive: true });
  const recordPath = join(runsDir, `${record.id}.json`);
  let markClosed = () => {};
  const live: { kill: () => void; cancelled: boolean; closing?: boolean; closed: Promise<void> } = { kill: () => {}, cancelled: false, closed: new Promise<void>((resolve) => (markClosed = resolve)) };
  const stopNote = () => (live.closing ? "[interrompido: o harness fechou]" : "[cancelado pelo usuário]");
  // Antes do record ir ao disco: quem o lê e cancela tem de achar o dono vivo, não um órfão.
  liveRuns.set(record.id, live);
  try {
    await writeRecord(recordPath, record);
  } catch (err) {
    liveRuns.delete(record.id);
    throw err;
  }
  // A transcrição mora ao lado do record; ".jsonl" fica fora do filtro ".json" de quem lê records.
  const transcript = openTranscript(join(runsDir, `${record.id}.jsonl`));
  transcript.write([{ t: "user", text: input.task }]);
  let streamed = false;
  input.onStart?.();
  const request = requestPath(runsDir, record.id);
  const poll = setInterval(() => {
    if (live.cancelled || !existsSync(request)) return;
    live.cancelled = true;
    live.kill();
  }, CANCEL_POLL_MS);
  poll.unref();
  // Thinking/texto ao vivo: o provider streama, o record regrava (com
  // throttle) e o board mostra o agente pensando enquanto ele trabalha.
  let lastWrite = 0;
  const onProgress = async (partial: { text?: string; thinking?: string; activity?: string; sessionId?: string; limits?: PlanLimits }) => {
    if (partial.limits) record.limits = partial.limits;
    if (partial.sessionId) record.sessionId = partial.sessionId;
    const now = Date.now();
    if (now - lastWrite < 1_500 && lastWrite !== 0) return;
    lastWrite = now;
    if (partial.thinking) record.thinking = tail(partial.thinking);
    if (partial.text) record.output = clean(tail(partial.text));
    if (partial.activity) record.activity = partial.activity;
    record.updatedAt = new Date().toISOString();
    await writeRecord(recordPath, record).catch(() => {});
  };
  try {
    const result = await input.provider.run({
      prompt: input.prompt,
      takeover: input.takeover,
      model: input.model,
      effort: input.effort,
      cwd: input.cwd,
      pluginDirs: input.pluginDirs,
      mcp: input.mcp,
      resume: input.resume,
      onProgress,
      onEvents: (events) => {
        streamed = true;
        transcript.write(events.map((e) => (e.t === "text" && !e.scope ? { ...e, text: clean(e.text) } : e)));
      },
      live: input.live && {
        hub: input.live,
        runId: record.id,
        agent: input.agent,
        epic: input.epic,
        task: input.task,
        onMessage: (text) => transcript.write([{ t: "user", text }]),
      },
      onChild: (kill, child) => {
        live.kill = kill;
        record.child = child;
        // Cancelado, ou TUI fechada, antes de o processo nascer: encerra assim que ele existe.
        if (input.live?.closed) live.cancelled = true;
        if (live.cancelled) kill();
      },
    });
    input.onRaw?.(result.text);
    if (result.exitCode === 0) await saveLessons(runsDir, input.agent, input.card ?? input.epic ?? "", parseLessons(result.text)).catch(() => {});
    result.text = clean(result.text);
    Object.assign(record, {
      durationMs: result.durationMs,
      updatedAt: new Date().toISOString(),
      exitCode: result.exitCode,
      costUsd: result.costUsd,
      tokensUsed: result.tokensUsed,
      limits: result.limits ?? record.limits,
      thinking: result.thinking && tail(result.thinking),
      activity: result.activity,
      sessionId: result.sessionId ?? record.sessionId,
      cpuMs: result.cpuMs,
      peakMemMb: result.peakMemMb,
      output: live.cancelled ? `${result.text}\n${stopNote()}`.trim() : result.text,
      cancelled: live.cancelled || undefined,
      interrupted: live.closing || undefined,
      status: live.cancelled ? ("cancelled" as const) : ("done" as const),
    });
    Object.assign(record, delivery(record));
    if (!streamed) {
      if (result.thinking) transcript.write([{ t: "thinking", text: result.thinking }]);
      if (result.text) transcript.write([{ t: "text", text: result.text }]);
    }
    const ok = result.exitCode === 0 && !live.cancelled;
    transcript.write([{
      t: "end",
      ok,
      cancelled: live.cancelled || undefined,
      error: ok || live.cancelled ? undefined : `exit ${result.exitCode}${result.text ? `: ${result.text.slice(-500)}` : ""}`,
      ms: result.durationMs,
      tokens: result.tokensUsed,
      costUsd: result.costUsd,
    }]);
    await writeRecord(recordPath, record);
  } catch (err) {
    // O provider lançou (binário ausente, rede, cancelamento de chamada de
    // API): o record fecha com o desfecho, nunca fica preso em running.
    Object.assign(record, {
      durationMs: Date.now() - startedAt.getTime(),
      updatedAt: new Date().toISOString(),
      exitCode: 1,
      output: `${record.output}\n${live.cancelled ? stopNote() : `[erro] ${(err as Error).message}`}`.trim(),
      cancelled: live.cancelled || undefined,
      interrupted: live.closing || undefined,
      status: live.cancelled ? ("cancelled" as const) : ("done" as const),
    });
    Object.assign(record, delivery(record));
    await writeRecord(recordPath, record).catch(() => {});
    transcript.write([{ t: "end", ok: false, cancelled: live.cancelled || undefined, error: live.cancelled ? undefined : (err as Error).message }]);
    if (!live.cancelled) throw err;
  } finally {
    clearInterval(poll);
    liveRuns.delete(record.id);
    await rm(request, { force: true }).catch(() => {});
    markClosed();
  }
  return record;
}

/** Depois disto, um run sem dono gravado não tem como estar vivo. */
const OWNERLESS_MS = 24 * 60 * 60_000;

/** O processo dono do run ainda existe? "unknown" = record antigo, sem dono gravado. */
export function ownerState(record: RunRecord): "alive" | "dead" | "unknown" {
  if (!record.pid) return Date.now() - Date.parse(record.updatedAt ?? record.startedAt) > OWNERLESS_MS ? "dead" : "unknown";
  if (record.pid === process.pid) return liveRuns.has(record.id) ? "alive" : "dead";
  if (record.pidStart && processStart(record.pid) !== record.pidStart) return "dead";
  try {
    process.kill(record.pid, 0);
    return "alive";
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM" ? "alive" : "dead";
  }
}

/** Encerra tudo que este processo tem rodando e espera os records fecharem. É o que roda antes de o harness sair. */
export async function shutdownRuns(): Promise<number> {
  const lives = [...liveRuns.values()];
  for (const live of lives) {
    live.closing = !live.cancelled; // quem a pessoa já tinha cancelado não volta
    live.cancelled = true;
    live.kill();
  }
  await stopAllChildren();
  await Promise.race([Promise.all(lives.map((live) => live.closed)), new Promise((resolve) => setTimeout(resolve, 2_000).unref())]);
  return lives.length;
}

/** Espera o record sair de "running"; false se o prazo acabar antes. */
export async function waitClosed(runsDir: string, id: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const record = await readFile(join(runsDir, `${id}.json`), "utf8").then((raw) => JSON.parse(raw) as RunRecord).catch(() => undefined);
    if (record && record.status !== "running") return true;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

export type CancelResult = "killed" | "requested" | "orphan-cleaned" | "wait-cancelled" | "already-done" | "not-found";

/**
 * Cancela um run pelo id. "killed": o dono é este processo e o agente já
 * recebeu o SIGINT (SIGKILL se não sair no prazo); "requested": o dono é
 * outro harness vivo e recebeu o pedido. Nos dois o record fecha quando o
 * agente sai. "orphan-cleaned": o dono morreu, record fechado na hora. É
 * o que a tecla `x` da TUI e o comando `stop` chamam.
 */
export async function cancelRunById(runsDir: string, id: string): Promise<CancelResult> {
  const live = liveRuns.get(id);
  if (live) {
    live.cancelled = true;
    live.kill();
    return "killed";
  }
  const path = join(runsDir, `${id}.json`);
  let record: RunRecord;
  try {
    record = JSON.parse(await readFile(path, "utf8")) as RunRecord;
  } catch {
    return "not-found";
  }
  if (record.status !== "running") {
    if (!record.retry || record.retry.at <= Date.now()) return "already-done";
    // Esperava a nova tentativa: quem espera lê isto e desiste.
    await writeRecord(path, { ...record, retry: undefined, status: "cancelled", cancelled: true });
    return "wait-cancelled";
  }
  if (ownerState(record) === "alive") {
    await writeFile(requestPath(runsDir, id), "");
    return "requested";
  }
  if (record.child) killSurvivor(record.child.pid, record.child.start);
  record.status = "cancelled";
  record.cancelled = true;
  record.exitCode = record.exitCode || -2;
  record.updatedAt = new Date().toISOString();
  record.output = `${record.output}\n[cancelado: run órfão, o processo dono não existe mais]`.trim();
  Object.assign(record, delivery(record));
  await writeRecord(path, record);
  return "orphan-cleaned";
}
