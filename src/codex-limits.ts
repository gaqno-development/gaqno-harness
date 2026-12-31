import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PlanLimits } from "./types.js";

/** O fim do arquivo basta: a medição mais nova é a última linha que a traz. */
const TAIL_BYTES = 256 * 1024;
const RECENT_DAYS = 8;
const MAX_FILES = 6;
const WINDOW_ID: Record<number, "five_hour" | "seven_day"> = { 300: "five_hour", 10_080: "seven_day" };

/** O uso do plano numa linha de sessão do Codex; linha de outro limite, ou sem percentual, não conta. */
export function parseCodexLimits(line: string): PlanLimits | undefined {
  if (!line.includes('"rate_limits"')) return undefined;
  try {
    const event = JSON.parse(line);
    const limits = event?.payload?.rate_limits;
    const at = Date.parse(event?.timestamp);
    if (!limits || !Number.isFinite(at) || (limits.limit_id && limits.limit_id !== "codex")) return undefined;
    const windows = [limits.primary, limits.secondary].flatMap((w) => {
      const id = WINDOW_ID[w?.window_minutes];
      return id && typeof w.used_percent === "number" && w.resets_at > 0 ? [{ id, used: w.used_percent / 100, resetsAt: w.resets_at * 1000 }] : [];
    });
    return windows.length ? { at, windows } : undefined;
  } catch {
    return undefined; // linha cortada pela leitura parcial
  }
}

async function tail(path: string): Promise<string[]> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const length = Math.min(size, TAIL_BYTES);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, size - length);
    return buffer.toString("utf8", 0, bytesRead).split("\n");
  } finally {
    await file.close();
  }
}

/**
 * A última medição do plano que o Codex gravou nas sessões desta máquina, feita
 * pelo harness ou fora dele. Só lê: não chama o Codex nem gasta cota.
 */
export async function readCodexLimits(root = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions")): Promise<PlanLimits | undefined> {
  const sub = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).sort().reverse();
  const days: string[] = [];
  for (const year of await sub(root))
    for (const month of days.length < RECENT_DAYS ? await sub(join(root, year)) : [])
      for (const day of days.length < RECENT_DAYS ? await sub(join(root, year, month)) : []) days.push(join(root, year, month, day));
  const files: { path: string; at: number }[] = [];
  for (const day of days.slice(0, RECENT_DAYS))
    for (const name of await sub(day)) {
      if (!name.endsWith(".jsonl")) continue;
      const path = join(day, name);
      const info = await stat(path).catch(() => undefined);
      if (info) files.push({ path, at: info.mtimeMs });
    }
  let latest: PlanLimits | undefined;
  for (const { path, at } of files.sort((a, b) => b.at - a.at).slice(0, MAX_FILES)) {
    if (latest && latest.at >= at) break;
    for (const line of (await tail(path).catch(() => [])).reverse()) {
      const found = parseCodexLimits(line);
      if (!found) continue;
      if (!latest || found.at > latest.at) latest = found;
      break;
    }
  }
  return latest;
}
