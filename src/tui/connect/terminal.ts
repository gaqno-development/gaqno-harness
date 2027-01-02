import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Terminal } from "../../connections/types.js";

const INTERRUPT = "\u0003";
const ERASE = new Set(["\u007f", "\b"]);

/** Enquanto outro programa usa o terminal, o Ctrl+C é dele, não do harness. */
async function yieldInterrupt<T>(work: () => Promise<T>): Promise<T> {
  const listeners = process.listeners("SIGINT");
  const ignore = () => {};
  process.removeAllListeners("SIGINT").on("SIGINT", ignore);
  try {
    return await work();
  } finally {
    process.off("SIGINT", ignore);
    for (const listener of listeners) process.on("SIGINT", listener);
  }
}

/** O terminal desta janela. Cada leitura abre e fecha a própria, para nada ecoar o segredo da seguinte. */
export class ProcessTerminal implements Terminal {
  say(text: string): void {
    process.stdout.write(`${text}\n`);
  }

  ask(question: string): Promise<string> {
    const reader = createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((resolve) => {
      reader.once("close", () => resolve("")); // Ctrl+C ou Ctrl+D: desistiu
      reader.question(question, (answer) => {
        resolve(answer.trim());
        reader.close();
      });
    });
  }

  async confirm(question: string): Promise<boolean> {
    return /^s(im)?$/i.test(await this.ask(`${question}? [s/N]: `));
  }

  askSecret(question: string): Promise<string> {
    const { stdin, stdout } = process;
    stdout.write(question);
    stdin.setRawMode?.(true);
    stdin.resume();
    return new Promise((resolve) => {
      let value = "";
      const finish = (answer: string) => {
        stdin.off("data", onData);
        stdin.setRawMode?.(false);
        stdin.pause();
        stdout.write("\n");
        resolve(answer.trim());
      };
      const onData = (chunk: Buffer) => {
        for (const ch of String(chunk)) {
          if (ch === "\r" || ch === "\n") return finish(value);
          if (ch === INTERRUPT) return finish("");
          if (ERASE.has(ch)) {
            if (value) stdout.write("\b \b");
            value = value.slice(0, -1);
          } else {
            value += ch;
            stdout.write("*");
          }
        }
      };
      stdin.on("data", onData);
    });
  }

  run(command: string, args: string[]): Promise<number> {
    return yieldInterrupt(
      () =>
        new Promise((resolve) => {
          const child = spawn(command, args, { stdio: "inherit" });
          child.on("error", () => resolve(127));
          child.on("close", (code) => resolve(code ?? 1));
        }),
    );
  }
}
