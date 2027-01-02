import { connect } from "node:net";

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
