import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseCodexLimits, readCodexLimits } from "../src/codex-limits.js";
import { limitsText } from "../src/usage.js";

const line = (timestamp: string, used: number, extra: object = {}) =>
  JSON.stringify({ timestamp, type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: used, window_minutes: 10_080, resets_at: 1_799_199_648 }, secondary: null, ...extra } } });

it("lê a semana e as 5 horas; ignora outro limite, janela desconhecida e linha cortada", () => {
  const both = parseCodexLimits(line("2026-12-31T02:00:00Z", 91, { secondary: { used_percent: 12, window_minutes: 300, resets_at: 1_798_700_000 } }));
  expect(both).toEqual({
    at: Date.parse("2026-12-31T02:00:00Z"),
    windows: [
      { id: "seven_day", used: 0.91, resetsAt: 1_799_199_648_000 },
      { id: "five_hour", used: 0.12, resetsAt: 1_798_700_000_000 },
    ],
  });
  expect(parseCodexLimits(line("2026-12-31T02:00:00Z", 5, { limit_id: "outro" }))).toBeUndefined();
  expect(parseCodexLimits(line("2026-12-31T02:00:00Z", 5, { primary: { used_percent: 5, window_minutes: 60, resets_at: 1 } }))).toBeUndefined();
  expect(parseCodexLimits(line("2026-12-31T02:00:00Z", 5).slice(9))).toBeUndefined();
  expect(limitsText(both, Date.parse("2026-12-31T02:00:00Z"))).toMatch(/^semana 91% \(zera 0\d\/01\) · 5 h 12%/);
  expect(limitsText(undefined, 0)).toBe("");
});

it("fica com a medição mais nova, mesmo numa sessão antiga retomada, e sem sessões não inventa", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-"));
  expect(await readCodexLimits(root)).toBeUndefined();
  const file = async (day: string, name: string, lines: string[], mtime: string) => {
    await mkdir(join(root, "2026", "12", day), { recursive: true });
    const path = join(root, "2026", "12", day, name);
    await writeFile(path, lines.join("\n"));
    await utimes(path, new Date(mtime), new Date(mtime));
  };
  await file("30", "sem-medicao.jsonl", ['{"timestamp":"x"}'], "2026-12-30T12:00:00Z");
  await file("30", "nova.jsonl", [line("2026-12-30T10:00:00Z", 40), "x".repeat(300_000), line("2026-12-30T10:05:00Z", 41)], "2026-12-30T10:05:00Z");
  await file("28", "retomada.jsonl", [line("2026-12-30T11:00:00Z", 55), "{}"], "2026-12-30T11:00:00Z");
  expect((await readCodexLimits(root))?.windows[0].used).toBe(0.55);
});
