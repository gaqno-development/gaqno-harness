import { loadLessons, memoryNews } from "../rolememory.js";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { LiveHub } from "../live.js";
import { ownerState, runAndRecord } from "../run.js";
import { TranscriptReader, type TranscriptEvent, type TranscriptLog } from "../transcript.js";
import type { Provider, RunRecord } from "../types.js";
import { blockedReason, buildChains, visibleChains } from "./session-model.js";

export interface SessionsData {
  records: RunRecord[];
  /** Transcrição por id de run, só das conversas que a lista mostra. */
  transcripts: Record<string, TranscriptEvent[]>;
  main: TranscriptEvent[];
  /** Runs deste processo que recebem mensagem enquanto trabalham. */
  live?: string[];
}

/**
 * Os dados da view de sessão, só do disco local (sem tracker, para o
 * acompanhamento não esperar rede). Relê apenas o que mudou: record por
 * mtime e tamanho, transcrição pelo que cresceu.
 */
export class SessionStore {
  private readonly records = new Map<string, { stamp: string; record: RunRecord }>();
  private readonly readers = new Map<string, TranscriptReader>();
  private readonly main?: TranscriptReader;
  constructor(private readonly runsDir: string, mainPath?: string) {
    if (mainPath) this.main = new TranscriptReader(mainPath);
  }

  private readRecords(): RunRecord[] {
    let files: string[] = [];
    try {
      files = readdirSync(this.runsDir).filter((f) => f.endsWith(".json"));
    } catch {
      return [];
    }
    for (const known of this.records.keys()) if (!files.includes(known)) this.records.delete(known);
    for (const file of files) {
      const path = join(this.runsDir, file);
      try {
        const { mtimeMs, size } = statSync(path);
        const stamp = `${mtimeMs}:${size}`;
        if (this.records.get(file)?.stamp === stamp) continue;
        const record = JSON.parse(readFileSync(path, "utf8")) as RunRecord;
        // .json alheio na pasta não é run: fica fora em vez de quebrar a tela.
        if (typeof record?.id !== "string" || typeof record.agent !== "string" || typeof record.startedAt !== "string") continue;
        this.records.set(file, { stamp, record });
      } catch {
        // lido no meio da escrita: vale o último bom até o próximo tick
      }
    }
    // O dono pode morrer sem regravar o record: isso se vê na hora, não no arquivo.
    return [...this.records.values()].map(({ record }) => (record.status === "running" && ownerState(record) === "dead" ? { ...record, orphan: true } : record));
  }

  load(open: string): SessionsData {
    const records = this.readRecords();
    const transcripts: Record<string, TranscriptEvent[]> = {};
    for (const run of visibleChains(records, open).flatMap((c) => c.runs)) {
      const reader = this.readers.get(run.id) ?? new TranscriptReader(join(this.runsDir, `${run.id}.jsonl`));
      this.readers.set(run.id, reader);
      transcripts[run.id] = reader.read();
    }
    // Conversa que saiu da lista não fica ocupando memória.
    for (const id of this.readers.keys()) if (!(id in transcripts)) this.readers.delete(id);
    return { records, transcripts, main: this.main?.read() ?? [] };
  }
}

/**
 * Manda a próxima mensagem de uma conversa terminada: retoma a sessão
 * do provider num run novo, ligado ao anterior. Resolve quando o run
 * nasceu; daí em diante quem mostra o andamento é o record.
 */
export async function continueRun(
  runsDir: string,
  id: string,
  message: string,
  deps: { getProvider: (id: string) => Provider; pluginDirs?: (record: RunRecord) => Promise<string[] | undefined>; mcp?: (record: RunRecord) => Promise<import("../mcp.js").McpAccess | undefined>; live?: LiveHub; clean?: (text: string) => string; onRaw?: (text: string) => void; onDone?: (record: RunRecord) => void; onFail?: (err: Error) => void },
): Promise<void> {
  const last = buildChains(new SessionStore(runsDir).load(id).records).find((c) => c.id === id)?.runs.at(-1);
  if (!last) throw new Error("o run não existe mais");
  const blocked = blockedReason(last);
  if (blocked) throw new Error(blocked);
  const provider = deps.getProvider(last.provider);
  const availability = await provider.available();
  if (!availability.ok) throw new Error(`provider ${provider.id} indisponível: ${availability.detail}`);
  const pluginDirs = await deps.pluginDirs?.(last);
  const mcp = await deps.mcp?.(last);
  const news = memoryNews(await loadLessons(runsDir, last.agent), Date.parse(last.startedAt), [last.card ?? last.epic ?? ""]);
  await new Promise<void>((resolve, reject) => {
    runAndRecord(runsDir, {
      agent: last.agent,
      provider,
      model: last.model,
      mode: last.mode,
      epic: last.epic,
      card: last.card,
      task: message,
      prompt: message + news,
      cwd: last.cwd ?? process.cwd(),
      pluginDirs,
      mcp,
      live: deps.live,
      resume: last.sessionId,
      continues: last.id,
      clean: deps.clean,
      onRaw: deps.onRaw,
      onStart: resolve,
    }).then((record) => (resolve(), deps.onDone?.(record)), (err: Error) => (reject(err), deps.onFail?.(err))); // depois de nascer, só o onFail avisa
  });
}

/**
 * Grava a conversa com o Maestro como transcrição. O texto do stream
 * fica de fora: ele traz a linha de despacho crua, e a resposta final
 * (com o que foi despachado) entra quando chega.
 */
export async function withMaestroTranscript(log: TranscriptLog, message: string, answer: (onEvents: (events: TranscriptEvent[]) => void) => Promise<string>, automatic = false): Promise<string> {
  log.write([automatic ? { t: "note", text: message } : { t: "user", text: message }]);
  try {
    const reply = await answer((events) => log.write(events.filter((e) => e.t !== "text" || e.scope)));
    log.write([{ t: "text", text: reply }]);
    return reply;
  } catch (err) {
    log.write([{ t: "end", ok: false, error: (err as Error).message }]);
    throw err;
  }
}
