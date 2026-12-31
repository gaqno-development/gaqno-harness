import type { ChildProcess } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

/**
 * O fim de um agente, em 2 estágios: o sinal gracioso primeiro e
 * SIGKILL no que sobrar. O agente tem filhos (as ferramentas), e parte
 * deles roda em sessão própria: sinalizar só o processo direto deixa
 * neto órfão trabalhando e segurando o pipe do run, e sinalizar só o
 * grupo não alcança as sessões. Por isso a família é levantada pelo
 * /proc ANTES do sinal, enquanto o parentesco ainda existe. Fora do
 * Linux vale só o grupo; no Windows, só o processo direto.
 */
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

/** O instante em que o processo nasceu: com o PID, identifica o processo mesmo que o número seja reaproveitado. */
export const processStart = (pid: number): string | undefined => procStat(pid)?.start;

/** O processo e todos os descendentes vivos, cada um com o instante em que nasceu. */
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
    // já saiu
  }
}

function killFamily(family: Map<number, string>): void {
  for (const [pid, start] of family) if (processStart(pid) === start) signal(pid, "SIGKILL");
}

/** Derruba o agente que sobreviveu ao dono; só age se o PID ainda for o mesmo processo do record. */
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

/** Depois que o harness começa a sair, nenhum agente novo nasce. */
export const isStopping = (): boolean => stopping;

/** Registra o processo (criado com detached: true, ou seja, líder do próprio grupo) e devolve como encerrá-lo. */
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
      // O agente saiu a pedido: quem sobrou da família é neto órfão.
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

/** O harness vai sair: encerra todos os agentes e espera eles fecharem. */
export async function stopAllChildren(): Promise<void> {
  stopping = true;
  const entries = [...alive];
  for (const entry of entries) entry.terminate("SIGINT");
  const deadline = new Promise((resolve) => setTimeout(resolve, graceMs() + 1_000).unref());
  await Promise.race([Promise.all(entries.map((entry) => entry.closed)), deadline]);
}

// Última barreira, síncrona: seja qual for o caminho da saída, nenhum
// agente continua gastando token sem o harness.
process.on("exit", () => {
  for (const entry of alive) entry.killNow();
});
