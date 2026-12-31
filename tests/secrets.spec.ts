import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { applyConfigToEnv, CONFIG_PATH } from "../src/config.js";
import { runCaptured } from "../src/executor.js";
import { resolveServer } from "../src/mcp.js";
import { spawnCapture } from "../src/providers.js";
import { writeRecord } from "../src/record-file.js";
import { agentEnv, maskSecrets } from "../src/secrets.js";
import { openTranscript } from "../src/transcript.js";

const NAMES = ["JIRA_API_TOKEN", "JIRA_EMAIL", "JIRA_BASE_URL", "OPENROUTER_API_KEY", "MEU_TOKEN"];
afterEach(() => NAMES.forEach((n) => delete process.env[n]));

it("a suíte não enxerga credencial nem a configuração da pessoa", () => {
  expect(Object.keys(process.env).filter((n) => /token|secret|passw|api_?key/i.test(n))).toEqual([]);
  expect(CONFIG_PATH.startsWith(tmpdir())).toBe(true);
});

it("credencial do arquivo serve ao harness e não chega ao agente; a exportada pela pessoa continua", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "seg-")), "config.json");
  await writeFile(path, JSON.stringify({ openrouterApiKey: "chave-do-openrouter", jira: { baseUrl: "https://x", email: "a@b.c", apiToken: "valor-do-jira" } }));
  process.env.MEU_TOKEN = "exportado-pela-pessoa";
  await applyConfigToEnv(path);
  expect(process.env.JIRA_API_TOKEN).toBe("valor-do-jira");
  const { stdout } = await spawnCapture(process.execPath, ["-e", "console.log(JSON.stringify(process.env))"], tmpdir());
  const seen = JSON.parse(stdout) as Record<string, string>;
  expect(NAMES.map((n) => seen[n])).toEqual([undefined, undefined, undefined, undefined, "exportado-pela-pessoa"]);
  expect(agentEnv().PATH).toBe(process.env.PATH);
  expect(maskSecrets("a valor-do-jira b chave-do-openrouter exportado-pela-pessoa")).toBe("a *** b *** ***");
  expect((await runCaptured(process.execPath, ["-p", "process.env.JIRA_EMAIL"])).output).toBe("a@b.c"); // outro harness ainda recebe
});

it("nada gravado leva credencial, e o arquivo continua legível", async () => {
  const dir = await mkdtemp(join(tmpdir(), "seg-"));
  const secret = `com"aspas\\e-barra`;
  resolveServer("s", { command: "x", env: { SENHA_PASSWORD: secret, MODO: "restricted-mode" }, headers: { Authorization: "Bearer cabecalho-secreto" } }, "t", {});
  const text = `x ${secret} cabecalho-secreto restricted-mode`;
  await writeRecord(join(dir, "r.json"), { text });
  openTranscript(join(dir, "t.jsonl")).write([{ t: "result", id: "1", text, lines: 1 }]);
  expect(JSON.parse(await readFile(join(dir, "r.json"), "utf8")).text).toBe("x *** *** restricted-mode");
  expect(JSON.parse(await readFile(join(dir, "t.jsonl"), "utf8")).text).toBe("x *** *** restricted-mode");
});

it("reconhece formato de token nunca visto e deixa texto comum em paz", () => {
  const long = "a1B2c3D4".repeat(5);
  for (const token of [`ATATT3x${long}=AB12`, `ghp_${long}`, `sk-ant-${long}`, `eyJhbGciOiJI.eyJzdWIiOiIx.${long}`]) expect(maskSecrets(`{"t":"${token}"}`)).toBe(`{"t":"***"}`);
  expect(maskSecrets("postgres://u:senha@host/db")).toBe("postgres://u:***@host/db");
  const plain = `commit 4bb04e4c0ffee4bb04e4c0ffee4bb04e4c0ffee1 task-list http://localhost:3000/a@b "token": 12`;
  expect(maskSecrets(plain)).toBe(plain);
});
