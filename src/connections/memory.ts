import { AiMemoryClient, aiMemoryBinary } from "../aimemory.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { installAiMemory, installAiMemoryHooks } from "../deps.js";
import { onPath } from "../path.js";
import { runDetached, waitUntil } from "./install.js";
import { memoryDataDir, moveToFreePort, readMemoryServer } from "./memory-server.js";
import type { Connection, Step, Terminal } from "./types.js";

const answers = (): Promise<boolean> => new AiMemoryClient().available().catch(() => false);

/** Agentes em que o `setup` mantém o endereço antigo quando a porta muda. */
const KEEPS_OLD_ADDRESS = [
  { command: "claude", id: "claude-code" },
  { command: "opencode", id: "open-code" },
];

async function updateAddress(terminal: Terminal, binary: string): Promise<void> {
  for (const { command, id } of KEEPS_OLD_ADDRESS) {
    if (!(await onPath(command))) continue;
    await terminal.run(binary, ["install-mcp", "--client", id, "--apply"]);
    await terminal.run(binary, ["install-hooks", "--agent", id, "--apply"]);
  }
}

/** O que o `setup` exige e não resolve sozinho: a configuração, os arquivos dos agentes e uma porta livre. */
async function prepare(terminal: Terminal, binary: string): Promise<number | undefined> {
  if (!existsSync(join(memoryDataDir(), "hooks"))) {
    terminal.say("Baixando os arquivos que ligam os agentes à memória…");
    await installAiMemoryHooks();
  }
  if (!(await readMemoryServer())) await terminal.run(binary, ["init"]);
  const port = await moveToFreePort();
  if (port) terminal.say(`A porta da memória estava ocupada por outro programa. Agora ela usa a ${port}.`);
  return port;
}

/** O `setup` do ai-memory mostra o que vai mudar e pede a confirmação dele. */
async function turnOn(terminal: Terminal): Promise<void> {
  const binary = await aiMemoryBinary();
  if (!binary) throw new Error("o ai-memory não foi encontrado depois de instalado");
  const external = (await readMemoryServer())?.external;
  if (external) throw new Error(`a memória configurada fica em ${external} e não respondeu, ou recusou o acesso: ligue esse servidor e tente de novo`);
  const moved = await prepare(terminal, binary);
  await terminal.run(binary, ["setup", "--language", "pt-BR"]);
  if (moved) await updateAddress(terminal, binary);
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
