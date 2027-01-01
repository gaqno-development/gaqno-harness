import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

/** Trava em disco: só uma janela do harness cuida da rotina. Trava de processo morto é retomada. */
export class WindowLock {
  constructor(private readonly path: string) {}

  /** O processo que segura a trava. */
  owner(): number | undefined {
    try {
      return Number(readFileSync(this.path, "utf8")) || undefined;
    } catch {
      return undefined;
    }
  }

  acquire(): boolean {
    for (let i = 0; i < 2; i++) {
      try {
        writeFileSync(this.path, String(process.pid), { flag: "wx" });
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
      const pid = this.owner();
      if (pid === process.pid) return true;
      if (pid && alive(pid)) return false;
      if (existsSync(this.path)) rmSync(this.path, { force: true });
    }
    return false;
  }

  release(): void {
    if (this.owner() === process.pid) rmSync(this.path, { force: true });
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
