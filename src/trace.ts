import { maskSecrets } from "./secrets.js";
import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { HarnessRun, TraceEvent } from "./contract.js";

/**
 * Trace Store do v2: um JSONL por run (eventos de cada transição,
 * append-only) + um JSON de snapshot do HarnessRun regravado a cada
 * transição. Snapshot permite resume; o JSONL permite replay/auditoria.
 * Idempotência: mutação externa só executa se o idempotencyKey ainda
 * não estiver no trace do run.
 */
export class TraceStore {
  constructor(private runsDir: string, private tracesDir: string) {}

  private runPath(runId: string) {
    return join(this.runsDir, `${runId}.json`);
  }
  private tracePath(runId: string) {
    return join(this.tracesDir, `${runId}.jsonl`);
  }

  async save(run: HarnessRun): Promise<void> {
    run.updatedAt = new Date().toISOString();
    await mkdir(this.runsDir, { recursive: true });
    await writeFile(this.runPath(run.runId), maskSecrets(JSON.stringify(run, null, 2)));
  }

  async emit(event: Omit<TraceEvent, "ts" | "runId"> & { runId: string }): Promise<void> {
    await mkdir(this.tracesDir, { recursive: true });
    const line: TraceEvent = { ts: new Date().toISOString(), ...event };
    await appendFile(this.tracePath(event.runId), maskSecrets(JSON.stringify(line)) + "\n");
  }

  async load(runId: string): Promise<HarnessRun | null> {
    try {
      return JSON.parse(await readFile(this.runPath(runId), "utf8")) as HarnessRun;
    } catch {
      return null;
    }
  }

  async list(): Promise<HarnessRun[]> {
    try {
      const files = (await readdir(this.runsDir)).filter((f) => f.endsWith(".json")).sort().reverse();
      const runs: HarnessRun[] = [];
      for (const f of files) runs.push(JSON.parse(await readFile(join(this.runsDir, f), "utf8")) as HarnessRun);
      return runs;
    } catch {
      return [];
    }
  }

  async events(runId: string): Promise<TraceEvent[]> {
    try {
      const text = await readFile(this.tracePath(runId), "utf8");
      return text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as TraceEvent);
    } catch {
      return [];
    }
  }

  /** true se a mutação com esta chave já foi registrada (não repetir). */
  async alreadyDone(runId: string, idempotencyKey: string): Promise<boolean> {
    const events = await this.events(runId);
    return events.some((e) => e.idempotencyKey === idempotencyKey && e.type === "commit");
  }
}
