import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const scratch = mkdtempSync(join(tmpdir(), "setup-cleanup-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("tests/setup.ts", () => {
  it("apaga a pasta de config temporária no fim do arquivo de teste", async () => {
    const childTmp = mkdtempSync(join(scratch, "tmp-"));
    const childHome = mkdtempSync(join(scratch, "home-"));
    await run(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "tests/theme.spec.ts"], {
      env: { ...process.env, TMPDIR: childTmp, HOME: childHome },
    });
    expect(readdirSync(childTmp).filter((name) => name.startsWith("harness-config-"))).toEqual([]);
  }, 60_000);
});
