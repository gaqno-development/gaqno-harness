import { maskSecrets } from "./secrets.js";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { processStart } from "./children.js";
import { excerpt } from "./maestro.js";

/** O que só existia na memória do harness: quem esperava a vez e as notícias que o coordenador ainda não leu. */
export interface PendingEpic {
  waiting: { agent: string; card?: string; task: string }[];
  news: string[];
}
export type Pending = Record<string, PendingEpic>;

interface PendingFile {
  pid: number;
  start: string;
  at: number;
  epics: Pending;
}

export interface PendingStore {
  save(epics: Pending): void;
  /** O harness está saindo: vale o último retrato, não o time sendo desmontado. */
  freeze(): void;
}

/** Um arquivo por janela aberta, regravado só quando muda. Síncrono porque o processo pode cair em seguida. */
export function openPending(dir: string): PendingStore {
  const path = join(dir, `${process.pid}.json`);
  let last = "{}";
  let frozen = false;
  return {
    save(epics) {
      const text = JSON.stringify(epics);
      if (frozen || text === last) return;
      try {
        if (text === "{}") rmSync(path, { force: true });
        else {
          mkdirSync(dir, { recursive: true });
          const file: PendingFile = { pid: process.pid, start: processStart(process.pid) ?? "", at: Date.now(), epics };
          writeFileSync(`${path}.tmp`, maskSecrets(JSON.stringify(file, null, 2)));
          renameSync(`${path}.tmp`, path);
        }
        last = text;
      } catch {
        // disco cheio ou sem permissão: o trabalho em curso não pode parar por causa disto
      }
    },
    freeze: () => void (frozen = true),
  };
}

/** Recolhe o que janelas já fechadas deixaram, sem o que passou da idade. Cada arquivo só é entregue uma vez. */
export async function takePending(dir: string, now: number, maxAgeMs: number): Promise<Pending> {
  const all: Pending = {};
  for (const name of (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"))) {
    const path = join(dir, name);
    const file = await readFile(path, "utf8").then((t) => JSON.parse(t) as PendingFile).catch(() => undefined);
    if (file && processStart(file.pid) === file.start) continue; // a janela dona ainda está aberta
    // Duas janelas abrindo juntas: só quem consegue apagar fica com ele.
    if (!(await rm(path).then(() => true, () => false))) continue;
    if (!file || now - file.at > maxAgeMs) continue;
    for (const [epic, { waiting, news }] of Object.entries(file.epics ?? {})) {
      const mine = (all[epic] ??= { waiting: [], news: [] });
      mine.waiting.push(...waiting);
      mine.news.push(...news);
    }
  }
  return all;
}

export function pendingMessage({ waiting, news }: PendingEpic): string {
  return [
    ...(waiting.length ? [`Esperavam a vez quando o harness fechou e NÃO começaram. Despache de novo os que ainda forem necessários:\n${waiting.map((w) => `- ${w.agent}${w.card ? ` no ${w.card}` : ""}: ${excerpt(w.task, 1_500)}`).join("\n")}`] : []),
    ...(news.length ? [`Notícias do time que você ainda não tinha recebido:\n${news.join("\n\n")}`] : []),
  ].join("\n\n");
}
