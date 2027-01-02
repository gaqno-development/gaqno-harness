import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ownerState } from "./run.js";
import type { RunRecord } from "./types.js";

export function ownCosts(records: RunRecord[]): RunRecord[] {
  const spent = new Map<string, number>();
  return records.map((r) => {
    if (r.provider !== "claude-code" || !r.sessionId || r.costUsd === undefined) return r;
    const before = spent.get(r.sessionId) ?? 0;
    spent.set(r.sessionId, Math.max(before, r.costUsd));
    return before && r.costUsd >= before ? { ...r, costUsd: r.costUsd - before, sessionCostUsd: r.costUsd } : r;
  });
}

export function asSaved({ orphan: _, sessionCostUsd, ...record }: RunRecord): RunRecord {
  return sessionCostUsd === undefined ? record : { ...record, costUsd: sessionCostUsd };
}

export class RunFiles {
  private readonly known = new Map<string, { stamp: string; record?: RunRecord }>();
  constructor(private readonly dir: string) {}

  read(): RunRecord[] {
    let files: string[] = [];
    try {
      files = readdirSync(this.dir).filter((f) => f.endsWith(".json")).sort();
    } catch {
      return [];
    }
    const present = new Set(files);
    for (const file of this.known.keys()) if (!present.has(file)) this.known.delete(file);
    const records: RunRecord[] = [];
    for (const file of files) {
      const path = join(this.dir, file);
      try {
        const { mtimeMs, size, ino } = statSync(path);
        const stamp = `${mtimeMs}:${size}:${ino}`;
        if (this.known.get(file)?.stamp !== stamp) {
          const record = JSON.parse(readFileSync(path, "utf8")) as RunRecord;
          const valid = typeof record?.id === "string" && typeof record.agent === "string" && typeof record.startedAt === "string";
          this.known.set(file, { stamp, record: valid ? record : undefined });
        }
      } catch {
      }
      const record = this.known.get(file)?.record;
      if (record) records.push(record.status === "running" && ownerState(record) === "dead" ? { ...record, orphan: true } : record);
    }
    return ownCosts(records);
  }
}
