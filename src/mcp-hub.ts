import { chmod, mkdir, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { McpGateway, serveGateway, type McpPool } from "./mcp.js";

export const hubPath = (pid = process.pid): string => join(process.env.XDG_RUNTIME_DIR ?? join(tmpdir(), `gaqno-harness-${userInfo().uid}`), "gaqno-harness", `mcp-${pid}.sock`);

export async function openHub(pool: McpPool, path = hubPath()): Promise<{ path: string; close: () => void }> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await rm(path, { force: true });
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {}).on("close", () => sockets.delete(socket));
    const lines = createInterface({ input: socket });
    lines.on("error", () => {});
    void (async () => {
      const each = lines[Symbol.asyncIterator]();
      const first = await each.next();
      const allow = (JSON.parse(String(first.value)) as { allow?: unknown }).allow;
      if (!Array.isArray(allow) || !allow.every((a) => typeof a === "string")) throw new Error("abertura inválida");
      await serveGateway(new McpGateway(pool, allow as string[]), { [Symbol.asyncIterator]: () => each }, (line) => void (socket.writable && socket.write(line)));
      socket.end();
    })().catch(() => socket.destroy());
  });
  await new Promise<void>((ok, no) => server.once("error", no).listen(path, ok));
  await chmod(path, 0o600);
  return {
    path,
    close: () => {
      server.close();
      for (const s of sockets) s.destroy();
    },
  };
}
