import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { askCodex } from "../src/codex-server.js";
import { parseOpencodeLimits, refreshPlanLimits } from "../src/plan-limits.js";
import { visibleWidth } from "../src/theme.js";
import { latestLimits, limitsText, rememberLimits, renderProviderUsage } from "../src/usage.js";

afterEach(() => vi.unstubAllEnvs());

const LATER = Date.now() + 3_600_000;
const GO = JSON.stringify({ data: { go: { rolling: { percent: 2, resetsAt: LATER }, weekly: { percent: 10, resetsAt: LATER }, monthly: { percent: 85, resetsAt: LATER } }, budgets: [] } });

async function program(name: string, body: string): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "harness-limits-"));
  await writeFile(join(dir, name), `#!/usr/bin/env node\n${body}`);
  await chmod(join(dir, name), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
}

const codex = (reply: string) => `require("readline").createInterface({ input: process.stdin }).on("line", (l) => { const m = JSON.parse(l); if (!m.id) return; console.log("aviso solto"); console.log(JSON.stringify({ id: m.id, ...(m.id === 1 ? { result: {} } : ${reply}) })); });`;

it("OpenCode: 5 horas, semana e mês; sem plano, nada", () => {
  const limits = parseOpencodeLimits(GO, 1);
  expect(limits?.windows.map(({ id, used }) => [id, used])).toEqual([["five_hour", 0.02], ["seven_day", 0.1], ["month", 0.85]]);
  expect(limitsText(limits, Date.now())).toMatch(/5 h 2%.*semana 10%.*mês 85%/);
  expect(parseOpencodeLimits('{"data":{"go":null}}', 1)).toBeUndefined();
});

it("as barras das três janelas alinham", () => {
  const out = renderProviderUsage(new Map(), undefined, 60, new Map([["opencode", parseOpencodeLimits(GO, Date.now())!]]));
  const bars = out.split("\n").slice(1);
  expect(bars).toHaveLength(3);
  expect(new Set(bars.map((line) => visibleWidth(line.slice(0, line.search(/[█░▰▱━─▓]/))))).size).toBe(1);
});

it("pergunta ao Codex, ignora linha solta, e explica a recusa e a saída", async () => {
  await program("codex", codex("{ result: { ok: m.method } }"));
  expect(await askCodex("account/rateLimits/read", 4_000)).toEqual({ ok: "account/rateLimits/read" });
  await program("codex", codex('{ error: { message: "sem conta" } }'));
  await expect(askCodex("x", 4_000)).rejects.toThrow("sem conta");
  await program("codex", "process.exit(0)");
  await expect(askCodex("x", 4_000)).rejects.toThrow();
});

it("lê os dois sem depender de sessão anterior, e não repete a leitura em seguida", async () => {
  await program("codex", codex(`{ result: { rateLimits: { primary: { usedPercent: 58, windowDurationMins: 10080, resetsAt: ${Math.round(LATER / 1000)} }, secondary: null } } }`));
  await program("opencode", `console.log(${JSON.stringify(GO)})`);
  await refreshPlanLimits();
  const limits = latestLimits([], Date.now());
  expect(limits.get("codex")?.windows).toMatchObject([{ id: "seven_day", used: 0.58 }]);
  expect(limits.get("opencode")?.windows).toHaveLength(3);
  let again = 0;
  await refreshPlanLimits([{ provider: "codex", read: async () => void again++ }]);
  expect(again).toBe(0);
});

it("leitura mais velha não substitui a mais nova", () => {
  const at = (when: number, used: number) => ({ at: when, windows: [{ id: "seven_day" as const, used, resetsAt: LATER }] });
  rememberLimits("teste", at(20, 0.5));
  rememberLimits("teste", at(10, 0.1));
  expect(latestLimits([], Date.now()).get("teste")?.windows[0].used).toBe(0.5);
});
