import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Provider, RunRecord } from "./types.js";

/**
 * Execução com record: grava o run como "running", roda o provedor e
 * regrava como "done". É o único caminho de execução do CLI (run,
 * dispatch e improve passam por aqui), então todo run aparece no
 * board/TUI com progresso ao vivo e custo.
 */
export async function runAndRecord(
  runsDir: string,
  input: { agent: string; provider: Provider; model?: string; mode: RunRecord["mode"]; epic?: string; task: string; prompt: string; cwd: string },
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
    startedAt: startedAt.toISOString(),
    durationMs: 0,
    exitCode: 0,
    output: "",
    status: "running",
  };
  await mkdir(runsDir, { recursive: true });
  const recordPath = join(runsDir, `${record.id}.json`);
  await writeFile(recordPath, JSON.stringify(record, null, 2));
  const result = await input.provider.run({ prompt: input.prompt, model: input.model, cwd: input.cwd });
  Object.assign(record, {
    durationMs: result.durationMs,
    exitCode: result.exitCode,
    costUsd: result.costUsd,
    tokensUsed: result.tokensUsed,
    cpuMs: result.cpuMs,
    peakMemMb: result.peakMemMb,
    output: result.text,
    status: "done" as const,
  });
  await writeFile(recordPath, JSON.stringify(record, null, 2));
  return record;
}
