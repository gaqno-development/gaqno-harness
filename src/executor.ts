import { spawn, type ChildProcess } from "node:child_process";

/**
 * A linha de comando da TUI: o usuário se serve DENTRO do dashboard,
 * sem sair do programa. Comandos comuns rodam como processo filho com
 * a saída capturada pro painel console; os interativos (o wizard do
 * `connect`) recebem o terminal de verdade, com a TUI suspensa.
 */
export function parseCommandLine(line: string): string[] {
  const args: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of line.matchAll(re)) args.push(match[1] ?? match[2] ?? match[3]);
  return args;
}

const INTERACTIVE = new Set(["connect"]);

export function isInteractiveCommand(argv: string[]): boolean {
  return INTERACTIVE.has(argv[0] ?? "");
}

const captured = new Set<ChildProcess>();

/** Quantos comandos da linha `:` ainda rodam. */
export const capturedCount = (): number => captured.size;

/** Pede a saída dos comandos que ainda rodam e espera: cada um é um harness que encerra os próprios agentes. */
export async function stopCaptured(): Promise<void> {
  await Promise.all(
    [...captured].map((child) => {
      const closed = new Promise((resolve) => child.once("close", resolve));
      child.kill("SIGTERM");
      return closed;
    }),
  );
}

/** Roda um comando capturando stdout+stderr; nunca lança — o exit code volta no resultado. */
export function runCaptured(command: string, argv: string[], opts?: { cwd?: string; env?: NodeJS.ProcessEnv }): Promise<{ output: string; exitCode: number }> {
  return new Promise((resolve) => {
    const child = spawn(command, argv, { cwd: opts?.cwd ?? process.cwd(), env: opts?.env ?? process.env });
    captured.add(child);
    child.once("close", () => captured.delete(child));
    child.once("error", () => captured.delete(child));
    let output = "";
    child.stdout.on("data", (d) => (output += d.toString()));
    child.stderr.on("data", (d) => (output += d.toString()));
    child.on("error", (err) => resolve({ output: `erro ao executar: ${err.message}`, exitCode: 1 }));
    child.on("close", (code) => resolve({ output: output.trimEnd(), exitCode: code ?? 1 }));
  });
}
