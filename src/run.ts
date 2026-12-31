import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openTranscript } from "./transcript.js";
import type { Provider, RunRecord } from "./types.js";

/**
 * Execução com record: grava o run como "running", roda o provedor e
 * regrava como "done". É o único caminho de execução do CLI (run,
 * dispatch e improve passam por aqui), então todo run aparece no
 * board/TUI com progresso ao vivo e custo.
 *
 * Cancelamento: cada run ao vivo registra a função que mata o processo
 * filho; `cancelRunById` usa o registro quando o run é deste processo e
 * limpa o record quando ele é órfão (o processo dono morreu e o record
 * ficou preso em "running").
 */
const liveRuns = new Map<string, { kill: () => void; cancelled: boolean }>();

export async function runAndRecord(
  runsDir: string,
  input: { agent: string; provider: Provider; model?: string; mode: RunRecord["mode"]; epic?: string; task: string; prompt: string; cwd: string; pluginDirs?: string[]; resume?: string; continues?: string; onStart?: () => void },
): Promise<RunRecord> {
  const startedAt = new Date();
  const record: RunRecord = {
    id: `${startedAt.toISOString().replace(/[:.]/g, "-")}-${input.agent}`,
    agent: input.agent,
    provider: input.provider.id,
    model: input.model,
    mode: input.mode,
    epic: input.epic,
    task: input.task,
    sessionId: input.resume,
    continues: input.continues,
    cwd: input.cwd,
    startedAt: startedAt.toISOString(),
    updatedAt: startedAt.toISOString(),
    durationMs: 0,
    exitCode: 0,
    output: "",
    status: "running",
  };
  await mkdir(runsDir, { recursive: true });
  const recordPath = join(runsDir, `${record.id}.json`);
  await writeFile(recordPath, JSON.stringify(record, null, 2));
  // A transcrição mora ao lado do record; ".jsonl" fica fora do filtro ".json" de quem lê records.
  const transcript = openTranscript(join(runsDir, `${record.id}.jsonl`));
  transcript.write([{ t: "user", text: input.task }]);
  let streamed = false;
  input.onStart?.();
  const live = { kill: () => {}, cancelled: false };
  liveRuns.set(record.id, live);
  // Thinking/texto ao vivo: o provider streama, o record regrava (com
  // throttle) e o board mostra o agente pensando enquanto ele trabalha.
  let lastWrite = 0;
  const onProgress = async (partial: { text?: string; thinking?: string; activity?: string; sessionId?: string }) => {
    if (partial.sessionId) record.sessionId = partial.sessionId;
    const now = Date.now();
    if (now - lastWrite < 1_500 && lastWrite !== 0) return;
    lastWrite = now;
    if (partial.thinking) record.thinking = partial.thinking.slice(0, 6_000);
    if (partial.text) record.output = partial.text.slice(0, 6_000);
    if (partial.activity) record.activity = partial.activity;
    record.updatedAt = new Date().toISOString();
    await writeFile(recordPath, JSON.stringify(record, null, 2)).catch(() => {});
  };
  try {
    const result = await input.provider.run({
      prompt: input.prompt,
      model: input.model,
      cwd: input.cwd,
      pluginDirs: input.pluginDirs,
      resume: input.resume,
      onProgress,
      onEvents: (events) => {
        streamed = true;
        transcript.write(events);
      },
      onChild: (kill) => {
        live.kill = kill;
      },
    });
    Object.assign(record, {
      durationMs: result.durationMs,
      updatedAt: new Date().toISOString(),
      exitCode: result.exitCode,
      costUsd: result.costUsd,
      tokensUsed: result.tokensUsed,
      thinking: result.thinking?.slice(0, 6_000),
      activity: result.activity,
      sessionId: result.sessionId ?? record.sessionId,
      cpuMs: result.cpuMs,
      peakMemMb: result.peakMemMb,
      output: live.cancelled ? `${result.text}\n[cancelado pelo usuário]`.trim() : result.text,
      cancelled: live.cancelled || undefined,
      status: "done" as const,
    });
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
  } catch (err) {
    transcript.write([{ t: "end", ok: false, error: (err as Error).message }]);
    throw err;
  } finally {
    liveRuns.delete(record.id);
  }
  await writeFile(recordPath, JSON.stringify(record, null, 2));
  return record;
}

export type CancelResult = "killed" | "orphan-cleaned" | "already-done" | "not-found";

/**
 * Cancela um run pelo id. Ao vivo neste processo: mata o processo filho
 * (o record fecha como cancelado quando o provider retorna). Órfão: o
 * record preso em "running" é fechado como cancelado na hora. É o que a
 * tecla `x` da TUI e o comando `stop` chamam.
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
  if (record.status !== "running") return "already-done";
  record.status = "done";
  record.cancelled = true;
  record.exitCode = record.exitCode || -2;
  record.updatedAt = new Date().toISOString();
  record.output = `${record.output}\n[cancelado — run órfão, o processo dono não existe mais]`.trim();
  await writeFile(path, JSON.stringify(record, null, 2));
  return "orphan-cleaned";
}
