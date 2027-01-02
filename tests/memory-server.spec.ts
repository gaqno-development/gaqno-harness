import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryDataDir, moveToFreePort, readMemoryServer } from "../src/connections/memory-server.js";

const servers: Server[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) server.close();
});

const occupy = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port));
    servers.push(server);
  });

function dataDir(port: number, extra = ""): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-mem-"));
  writeFileSync(join(dir, "config.toml"), `language = "en"\nbind = "127.0.0.1:${port}"\n${extra}# server_url = "http://x"\n`);
  return dir;
}

describe("o servidor da memória", () => {
  it("troca só a porta quando outro programa a ocupa", async () => {
    const port = await occupy();
    const dir = dataDir(port);
    const moved = await moveToFreePort(dir);
    expect(moved).toBeGreaterThan(port);
    expect(readFileSync(join(dir, "config.toml"), "utf8")).toBe(`language = "en"\nbind = "127.0.0.1:${moved}"\n# server_url = "http://x"\n`);
    expect(await moveToFreePort(dir)).toBeUndefined();
  });

  it("lê o endereço de um servidor que já existe, e ignora o comentado", async () => {
    expect((await readMemoryServer(dataDir(1)))?.external).toBeUndefined();
    expect((await readMemoryServer(dataDir(1, 'server_url = "http://outro"\n')))?.external).toBe("http://outro");
    expect(await readMemoryServer("/nao/existe")).toBeUndefined();
  });

  it("porta ocupada pela própria memória não é trocada", async () => {
    const memory = createHttpServer((_, res) => res.setHeader("content-type", "application/json").end("{}"));
    await new Promise<void>((resolve) => memory.listen(0, "127.0.0.1", resolve));
    servers.push(memory);
    expect(await moveToFreePort(dataDir((memory.address() as { port: number }).port))).toBeUndefined();
  });

  it("segue as variáveis do próprio ai-memory", () => {
    expect(memoryDataDir({ AI_MEMORY_DATA_DIR: "/a" })).toBe("/a");
    expect(memoryDataDir({ XDG_DATA_HOME: "/b" })).toBe("/b/ai-memory");
  });
});

describe("ligar a memória", () => {
  async function turnOn(dir: string) {
    const bin = mkdtempSync(join(tmpdir(), "harness-bin-"));
    for (const name of ["ai-memory", "claude"]) {
      writeFileSync(join(bin, name), `#!/bin/sh\n[ "$1" = status ] && { [ -f ${bin}/ligado ]; exit; }\nexit 0\n`);
      chmodSync(join(bin, name), 0o755);
    }
    mkdirSync(join(dir, "hooks"));
    vi.stubEnv("AI_MEMORY_DATA_DIR", dir);
    vi.stubEnv("AI_MEMORY_BIN", join(bin, "ai-memory"));
    vi.stubEnv("PATH", `${bin}:/bin:/usr/bin`);
    const { memoryConnection } = await import("../src/connections/memory.js");
    const ran: string[] = [];
    const run = memoryConnection.nextStep({ state: "offline", detail: "" })!.run({
      say: () => {}, ask: async () => "", askSecret: async () => "", confirm: async () => false,
      run: async (_command, args) => (ran.push(args.join(" ")), args[0] === "setup" && writeFileSync(join(bin, "ligado"), ""), 0),
    });
    return { run, ran };
  }

  it("com a porta ocupada, muda antes do setup e atualiza o agente que ficaria no endereço velho", async () => {
    const { run, ran } = await turnOn(dataDir(await occupy()));
    await run;
    expect(ran.slice(0, 3)).toEqual(["setup --language pt-BR", "install-mcp --client claude-code --apply", "install-hooks --agent claude-code --apply"]);
  });

  it("apontada para um servidor que já existe, não liga outro", async () => {
    const dir = dataDir(1, 'server_url = "http://outro"\n');
    const { run, ran } = await turnOn(dir);
    await expect(run).rejects.toThrow("http://outro");
    expect(ran).toEqual([]);
    expect(existsSync(join(dir, "config.toml"))).toBe(true);
  });
});
