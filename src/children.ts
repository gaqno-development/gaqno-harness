import type { ChildProcess } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

const graceMs = () => Number(process.env.HARNESS_KILL_GRACE_MS ?? 5_000);

function procStat(pid: number): { ppid: number; start: string } | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { ppid: Number(fields[1]), start: fields[19] };
  } catch {
    return undefined;
  }
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export const processStart = (pid: number): string | undefined => procStat(pid)?.start;

function familyOf(root: number): Map<number, string> {
  const family = new Map<number, string>();
  const start = processStart(root);
  if (!start) return family;
  family.set(root, start);
  const children = new Map<number, [number, string][]>();
  for (const name of readdirSync("/proc")) {
    const pid = Number(name);
    const stat = Number.isInteger(pid) ? procStat(pid) : undefined;
    if (stat) children.set(stat.ppid, [...(children.get(stat.ppid) ?? []), [pid, stat.start]]);
  }
  const queue = [root];
  for (let parent = queue.pop(); parent !== undefined; parent = queue.pop()) {
    for (const [pid, born] of children.get(parent) ?? []) {
      if (family.has(pid)) continue;
      family.set(pid, born);
      queue.push(pid);
    }
  }
  return family;
}

function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
  }
}

function killFamily(family: Map<number, string>): void {
  for (const [pid, start] of family) if (processStart(pid) === start) signal(pid, "SIGKILL");
}

export function killSurvivor(pid: number, start: string): void {
  if (processStart(pid) === start) killFamily(familyOf(pid));
}

interface Supervised {
  terminate: (name: NodeJS.Signals) => void;
  killNow: () => void;
  closed: Promise<void>;
}
const alive = new Set<Supervised>();
let stopping = false;

export const isStopping = (): boolean => stopping;

export function supervise(child: ChildProcess): (name: NodeJS.Signals) => void {
  const pid = child.pid;
  if (!pid) return () => {};
  let family: Map<number, string> | undefined;
  let timer: NodeJS.Timeout | undefined;
  const signalGroup = (name: NodeJS.Signals) => {
    if (process.platform === "win32") child.kill(name);
    else signal(-pid, name);
  };
  const killNow = () => {
    killFamily(new Map([...(family ?? []), ...familyOf(pid)]));
    signalGroup("SIGKILL");
  };
  const terminate = (name: NodeJS.Signals) => {
    if (family) return;
    family = familyOf(pid);
    signalGroup(name);
    timer = setTimeout(killNow, graceMs());
  };
  const entry: Supervised = {
    terminate,
    killNow,
    closed: new Promise((resolve) => {
      child.once("exit", () => {
        clearTimeout(timer);
        if (family) killNow();
      });
      child.once("close", () => {
        alive.delete(entry);
        resolve();
      });
    }),
  };
  alive.add(entry);
  return terminate;
}

export async function stopAllChildren(): Promise<void> {
  stopping = true;
  const entries = [...alive];
  for (const entry of entries) entry.terminate("SIGINT");
  const deadline = new Promise((resolve) => setTimeout(resolve, graceMs() + 1_000).unref());
  await Promise.race([Promise.all(entries.map((entry) => entry.closed)), deadline]);
}

process.on("exit", () => {
  for (const entry of alive) entry.killNow();
});
