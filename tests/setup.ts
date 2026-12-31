import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Teste que falha imprime os valores que comparou: nenhum pode ser credencial de verdade.
for (const name of Object.keys(process.env)) if (/token|secret|passw|api_?key|private_?key|credential|database_ur|dsn|^jira_/i.test(name)) delete process.env[name];
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), "harness-config-"));
