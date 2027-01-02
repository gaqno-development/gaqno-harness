import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

for (const name of Object.keys(process.env)) if (/token|secret|passw|api_?key|private_?key|credential|database_ur|dsn|^jira_/i.test(name)) delete process.env[name];
const configHome = mkdtempSync(join(tmpdir(), "harness-config-"));
process.env.XDG_CONFIG_HOME = configHome;
afterAll(() => rmSync(configHome, { recursive: true, force: true }));
