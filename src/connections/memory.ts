import { AiMemoryClient, aiMemoryBinary } from "../aimemory.js";
import { installAiMemory } from "../deps.js";
import { runDetached, waitUntil } from "./install.js";
import type { Connection, Step, Terminal } from "./types.js";

const answers = (): Promise<boolean> => new AiMemoryClient().available().catch(() => false);

/** O `setup` do ai-memory mostra o que vai mudar e pede a confirmação dele. */
async function turnOn(terminal: Terminal): Promise<void> {
  const binary = await aiMemoryBinary();
  if (!binary) throw new Error("o ai-memory não foi encontrado depois de instalado");
  await terminal.run(binary, ["setup", "--language", "pt-BR"]);
  if (await waitUntil(answers, 6)) return;
  if (!(await terminal.confirm("O servidor não ficou ligado como serviço. Ligar agora, só até o computador reiniciar"))) return;
  await runDetached(terminal, `"${binary}" serve --transport http`);
  if (!(await waitUntil(answers))) throw new Error("o servidor não respondeu. Para ver o motivo, rode: ai-memory serve --transport http");
}

const turnOnMemory: Step = { label: "ligar", command: "ai-memory setup", run: turnOn };

const installMemory: Step = {
  label: "instalar e ligar",
  command: "download do ai-memory, conferido por sha256, e ai-memory setup",
  async run(terminal) {
    terminal.say("Baixando o ai-memory…");
    terminal.say(await installAiMemory());
    await turnOn(terminal);
  },
};

/** O BRAIN é opcional: sem ele, o harness usa a memória local. */
export const memoryConnection: Connection = {
  id: "ai-memory",
  label: "BRAIN",
  group: "memory",
  async check() {
    if (await answers()) return { state: "ok", detail: "ai-memory acessível" };
    if (await aiMemoryBinary()) return { state: "offline", detail: "instalado, mas desligado ou sem acesso; a memória fica local" };
    return { state: "install", detail: "não instalado" };
  },
  nextStep: ({ state }) => (state === "install" ? installMemory : state === "offline" ? turnOnMemory : undefined),
};
