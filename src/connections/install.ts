import { join } from "node:path";
import { canWrite, onPath } from "../path.js";
import { spawnCapture } from "../providers.js";
import type { Terminal } from "./types.js";

/** Como um programa é instalado e do que o instalador dele precisa. */
export interface Installer {
  command: string;
  needs: string[];
}

export const npmInstaller = (pkg: string): Installer => ({ command: `npm i -g ${pkg}`, needs: ["npm"] });
export const scriptInstaller = (url: string, shell: "bash" | "sh", ...extra: string[]): Installer => ({ command: `curl -fsSL ${url} | ${shell}`, needs: ["curl", ...extra] });

/** Gerenciadores de pacote do sistema, na ordem de procura. */
const SYSTEM_INSTALLERS: { manager: string; command(tool: string): string }[] = [
  { manager: "apt-get", command: (tool) => `sudo apt-get update && sudo apt-get install -y ${tool}` },
  { manager: "dnf", command: (tool) => `sudo dnf install -y ${tool}` },
  { manager: "pacman", command: (tool) => `sudo pacman -S --noconfirm ${tool}` },
  { manager: "brew", command: (tool) => `brew install ${tool}` },
];

/** Roda uma linha de shell em que qualquer parte que falha, falha tudo. */
export const runShell = (terminal: Terminal, command: string): Promise<number> => terminal.run("bash", ["-c", `set -o pipefail; ${command}`]);

async function systemCommand(tool: string): Promise<string | undefined> {
  for (const { manager, command } of SYSTEM_INSTALLERS) if (await onPath(manager)) return command(tool);
  return undefined;
}

/** Garante um programa pelo gerenciador de pacotes do sistema. */
export async function ensureTool(terminal: Terminal, tool: string): Promise<void> {
  if (await onPath(tool)) return;
  const found = await systemCommand(tool);
  if (!found) throw new Error(`falta o ${tool}: instale pelo gerenciador de pacotes do sistema`);
  const command = process.getuid?.() === 0 ? found.replaceAll("sudo ", "") : found;
  terminal.say(`Falta o ${tool}, necessário aqui. Rodando: ${command}`);
  await runShell(terminal, command);
  if (!(await onPath(tool))) throw new Error(`o ${tool} não foi instalado. Rode à mão: ${command}`);
}

/** Node do sistema guarda os pacotes globais numa pasta do root: nesse caso, instala na pasta do usuário. */
async function npmPrefix(): Promise<string> {
  const { stdout } = await spawnCapture("npm", ["prefix", "-g"], process.cwd(), 10_000);
  return (await canWrite(join(stdout.trim(), "bin"))) ? "" : ' --prefix "$HOME/.local"';
}

/** Instala com o que for preciso antes. Lança se algo não der certo. */
export async function install(terminal: Terminal, { command, needs }: Installer): Promise<void> {
  for (const tool of needs) await ensureTool(terminal, tool);
  const line = needs.includes("npm") ? `${command}${await npmPrefix()}` : command;
  terminal.say(`Rodando: ${line}\n`);
  const code = await runShell(terminal, line);
  if (code !== 0) throw new Error(`a instalação não terminou (saída ${code}). Rode à mão: ${line}`);
}

/** Espera um serviço recém-ligado responder. */
export async function waitUntil(ready: () => Promise<boolean>, attempts = 20, pauseMs = 500): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    if (await ready()) return true;
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
  return false;
}

/** Deixa um programa rodando depois que o harness fecha. */
export const runDetached = (terminal: Terminal, command: string): Promise<number> => runShell(terminal, `nohup ${command} >/dev/null 2>&1 </dev/null &`);
