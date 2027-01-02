import { handoff } from "../failover.js";
import { loadLessons, memoryNews } from "../rolememory.js";
import { join } from "node:path";
import type { LiveHub } from "../live.js";
import { runAndRecord } from "../run.js";
import { RunFiles } from "../run-files.js";
import { TranscriptReader, type TranscriptEvent, type TranscriptLog } from "../transcript.js";
import type { AgentDef, Provider, RunRecord } from "../types.js";
import { blockedReason, buildChains, isRunning, visibleChains } from "./session-model.js";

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
  private readonly files: RunFiles;
  private readonly readers = new Map<string, TranscriptReader>();
  private readonly main?: TranscriptReader;
  constructor(private readonly runsDir: string, mainPath?: string) {
    this.files = new RunFiles(runsDir);
    if (mainPath) this.main = new TranscriptReader(mainPath);
  }

  load(open: string): SessionsData {
    const records = this.files.read();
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
  deps: { getProvider: (id: string) => Provider; /** Quem atende agora: o provider do agente ou, sem cota, outro. */ pick?: (last: RunRecord) => Promise<{ provider: Provider; takeover: boolean } & Pick<AgentDef, "model" | "effort">>; /** O papel e as regras do agente, para uma conversa que começa do zero. */ brief?: (last: RunRecord, text: string) => Promise<string>; /** Recomeçar com um resumo, em vez de retomar. */ restart?: (last: RunRecord) => boolean; pluginDirs?: (record: RunRecord) => Promise<string[] | undefined>; mcp?: (record: RunRecord) => Promise<import("../mcp.js").McpAccess | undefined>; live?: LiveHub; clean?: (text: string) => string; onRaw?: (text: string) => void; onDone?: (record: RunRecord) => void; onFail?: (err: Error) => void },
): Promise<void> {
  const runs = buildChains(new SessionStore(runsDir).load(id).records).find((c) => c.id === id)?.runs ?? [];
  const last = runs.at(-1);
  if (!last) throw new Error("o run não existe mais");
  if (isRunning(last)) throw new Error(blockedReason(last));
  const picked = await deps.pick?.(last);
  const provider = picked?.provider ?? deps.getProvider(last.provider);
  const switched = provider.id !== last.provider && Boolean(deps.brief);
  const restarting = !switched && Boolean(deps.brief && deps.restart?.(last));
  const blocked = switched || restarting ? undefined : blockedReason(last);
  if (blocked) throw new Error(blocked);
  // Trocou de provider: volta à conversa que ele já teve aqui ou começa uma, sabendo o que os outros fizeram.
  const own = restarting ? undefined : switched ? runs.filter((r) => r.provider === provider.id && r.sessionId).at(-1) : last;
  const resumed = (from: RunRecord) => (switched ? handoff(runsDir, runs.slice(runs.indexOf(from) + 1), message, "returning") : message);
  const text = own ? resumed(own) : await deps.brief!(last, handoff(runsDir, runs, message, restarting ? "restart" : "takeover"));
  const availability = await provider.available();
  if (!availability.ok) throw new Error(`provider ${provider.id} indisponível: ${availability.detail}`);
  const pluginDirs = await deps.pluginDirs?.(last);
  const mcp = await deps.mcp?.(last);
  const news = memoryNews(await loadLessons(runsDir, last.agent), Date.parse(last.startedAt), [last.card ?? last.epic ?? ""]);
  await new Promise<void>((resolve, reject) => {
    runAndRecord(runsDir, {
      agent: last.agent,
      provider,
      model: (own ?? picked)?.model,
      effort: (own ?? picked)?.effort,
      takeover: picked?.takeover,
      mode: last.mode,
      epic: last.epic,
      card: last.card,
      task: message,
      prompt: text + news,
      cwd: last.cwd ?? process.cwd(),
      pluginDirs,
      mcp,
      live: deps.live,
      resume: own?.sessionId,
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
