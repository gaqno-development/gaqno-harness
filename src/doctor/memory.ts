import { memoryConnection } from "../connections/memory.js";
import { readMemoryServer } from "../connections/memory-server.js";
import type { Terminal } from "../connections/types.js";
import { spawnCapture } from "../providers.js";
import { mend, type Check } from "./types.js";

const COMMAND_TIMEOUT_MS = 120_000;
const noAnswer = async (): Promise<string> => {
  throw new Error("este passo precisa de uma resposta: digite /connect");
};

const unattended: Terminal = {
  say: () => {},
  ask: noAnswer,
  askSecret: noAnswer,
  confirm: async () => true,
  run: async (command, args) => (await spawnCapture(command, args, process.cwd(), COMMAND_TIMEOUT_MS)).code,
};

export const memoryAnswers = (connection = memoryConnection, terminal = unattended): Check => async (context) => {
  const server = await readMemoryServer();
  if (!server) return [];
  const health = await connection.check();
  if (health.state === "ok") return [];
  if (server.external) return [{ state: "problem", title: `a memória fica em ${server.external} e não respondeu, ou recusou o acesso`, next: "ligue esse servidor; até lá, a memória usada é a local" }];
  if (health.state !== "offline") return [{ state: "problem", title: `a memória está configurada, mas o programa ai-memory: ${health.detail}`, next: "digite /connect" }];
  const turnOn = async () => {
    await connection.nextStep(health)!.run(terminal);
    if ((await connection.check()).state !== "ok") throw new Error("o servidor não respondeu. Para ver o motivo, rode: ai-memory serve --transport http");
  };
  return [await mend(context, "liguei a memória, que estava sem resposta", "a memória está instalada, mas não responde", turnOn)];
};
