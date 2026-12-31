import { chmod, mkdir, rm } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { McpGateway, serveGateway, type McpPool } from "./mcp.js";

/** Pasta só do usuário: quem abre o canal usa as credenciais dos servidores. */
export const hubPath = (pid = process.pid): string => join(process.env.XDG_RUNTIME_DIR ?? join(tmpdir(), `gaqno-harness-${userInfo().uid}`), "gaqno-harness", `mcp-${pid}.sock`);

/**
 * A central: as conexões vivem no harness aberto, uma por servidor, e o
 * portão de cada agente só repassa. A primeira linha diz o que o agente
 * pode usar; o resto é o protocolo MCP.
 */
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

/** Liga a entrada e a saída de um agente à central. Falso se ela não está mais lá: quem chama abre os servidores por conta própria. */
export function relay(path: string, allow: string[], input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path);
    let open = false;
    socket.once("connect", () => {
      open = true;
      socket.write(`${JSON.stringify({ allow })}\n`);
      input.pipe(socket);
      socket.pipe(output, { end: false });
    });
    socket.on("error", () => {});
    socket.once("close", () => resolve(open));
  });
}
