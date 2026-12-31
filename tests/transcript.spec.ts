import { readFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseClaudeStream } from "../src/providers.js";
import { runAndRecord } from "../src/run.js";
import { claudeParser, codexParser, MAX_RESULT_CHARS, openTranscript, streamFeed, TranscriptReader, type StreamParser, type TranscriptEvent } from "../src/transcript.js";
import type { Provider } from "../src/types.js";

const fixture = readFileSync(new URL("./fixtures/claude-subagent.jsonl", import.meta.url), "utf8");
const feedAll = (parser: StreamParser, text: string): TranscriptEvent[] => text.split("\n").flatMap((l) => parser.push(l));
const line = (o: unknown) => JSON.stringify(o);

describe("claudeParser (stream-json, incremental)", () => {
  it("separa o que é do run principal do que é do subagente", () => {
    const events = feedAll(claudeParser(), fixture);
    const main = events.filter((e) => !e.scope && e.t !== "subagent");
    expect(main).toEqual([
      { t: "thinking", text: "vou delegar a leitura" },
      { t: "tool", id: "toolu_agent1", name: "Agent", summary: "Agent: Ler a.txt" },
      { t: "result", id: "toolu_agent1", text: "relatorio do subagente", lines: 1 },
      { t: "text", text: "O arquivo diz ola mundo." },
    ]);
    expect(events.filter((e) => e.scope === "toolu_agent1" && e.t !== "subagent").map((e) => e.t)).toEqual(["user", "tool", "result", "thinking", "text"]);
  });

  it("o ciclo do subagente: nasce rodando com nome e tarefa, atualiza tokens, fecha concluído", () => {
    const subs = feedAll(claudeParser(), fixture).filter((e) => e.t === "subagent");
    expect(subs[0]).toMatchObject({ id: "toolu_agent1", name: "general-purpose", task: "Ler a.txt", status: "running" });
    expect(subs.some((e) => e.t === "subagent" && e.tokens === 900)).toBe(true);
    expect(subs.filter((e) => e.t === "subagent" && e.status === "done")[0]).toMatchObject({ tokens: 1200, ms: 1870 });
  });

  it("texto e thinking do subagente não vazam para a saída do run, e o session_id é guardado", () => {
    const parsed = parseClaudeStream(fixture.split("\n").filter((l) => !l.includes('"result","subtype"')).join("\n"));
    expect(parsed.text).toBe("O arquivo diz ola mundo.");
    expect(parsed.thinking).toBe("vou delegar a leitura");
    expect(parsed.activity).toBe("Agent: Ler a.txt");
    expect(parseClaudeStream(fixture).sessionId).toBe("sess-0001");
  });

  it("subagente em segundo plano não fecha no retorno imediato da ferramenta, só na notificação", () => {
    const p = claudeParser();
    p.push(line({ type: "assistant", message: { content: [{ type: "tool_use", id: "bg", name: "Agent", input: { description: "longo", run_in_background: true } }] } }));
    const back = p.push(line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "bg", content: "lançado" }] } }));
    expect(back.some((e) => e.t === "subagent" && e.status === "done")).toBe(false);
    const end = p.push(line({ type: "system", subtype: "task_notification", tool_use_id: "bg", status: "failed" }));
    expect(end).toEqual([{ t: "subagent", id: "bg", status: "failed" }]);
  });

  it("comando em segundo plano (task que não é agente) não vira subagente", () => {
    const p = claudeParser();
    p.push(line({ type: "assistant", message: { content: [{ type: "tool_use", id: "sh", name: "Bash", input: { command: "sleep 9" } }] } }));
    expect(p.push(line({ type: "system", subtype: "task_started", tool_use_id: "sh", task_type: "local_bash", description: "x" }))).toEqual([]);
  });

  it("subagente de subagente guarda quem o criou", () => {
    const p = claudeParser();
    p.push(line({ type: "assistant", message: { content: [{ type: "tool_use", id: "a", name: "Agent", input: { description: "pai" } }] } }));
    const events = p.push(line({ type: "assistant", parent_tool_use_id: "a", message: { content: [{ type: "tool_use", id: "b", name: "Task", input: { description: "filho" } }] } }));
    expect(events).toContainEqual({ t: "subagent", scope: "a", id: "b", task: "filho", status: "running" });
  });

  it("resultado gigante é cortado, com o total de linhas preservado, e a falha é marcada", () => {
    const content = Array.from({ length: 5_000 }, (_, i) => `linha ${i}`).join("\n");
    const [e] = claudeParser().push(line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "x", is_error: true, content }] } }));
    if (e.t !== "result") throw new Error("esperava result");
    expect(e.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(e.lines).toBe(5_000);
    expect(e.error).toBe(true);
  });

  it("run que fecha em erro sem texto devolve o motivo, não um vazio", () => {
    expect(parseClaudeStream(line({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["sessão não encontrada"] })).text).toBe("sessão não encontrada");
  });

  it("linha quebrada, vazia ou JSON que não é objeto não derruba o parser", () => {
    const p = claudeParser();
    for (const l of ["", "{quebrado", "null", "42", '{"type":"assistant","message":{"content":"texto solto"}}', '{"type":"assistant","message":{"content":[null]}}']) expect(p.push(l)).toEqual([]);
  });
});

describe("codexParser (--json)", () => {
  it("reasoning, agent_message e command_execution; o início e o fim do comando não duplicam a chamada", () => {
    const events = feedAll(
      codexParser(),
      [
        line({ type: "item.completed", item: { id: "0", type: "reasoning", text: "pensando" } }),
        line({ type: "item.started", item: { id: "1", type: "command_execution", command: "ls", aggregated_output: "" } }),
        line({ type: "item.completed", item: { id: "1", type: "command_execution", command: "ls", aggregated_output: "a\nb\n", exit_code: 2 } }),
        line({ type: "item.completed", item: { id: "2", type: "agent_message", text: "feito" } }),
      ].join("\n"),
    );
    expect(events).toEqual([
      { t: "thinking", text: "pensando" },
      { t: "tool", id: "1", name: "Bash", summary: "Bash: ls" },
      { t: "result", id: "1", text: "a\nb", lines: 2, error: true },
      { t: "text", text: "feito" },
    ]);
  });
});

describe("streamFeed", () => {
  it("cada linha passa pelo parser uma única vez, mesmo partida entre pedaços e sem \\n no fim", () => {
    const seen: string[] = [];
    const parser: StreamParser = { push: (l) => (seen.push(l), []), snapshot: () => ({ text: seen.join("|"), sawJson: true }) };
    const feed = streamFeed({}, parser);
    feed.chunk("um\ndo");
    feed.chunk("is\ntr");
    feed.chunk("ês");
    expect(feed.end().text).toBe("um|dois|três");
    expect(seen).toEqual(["um", "dois", "três"]);
  });
});

describe("gravação e leitura do JSONL", () => {
  it("append-only, com 0600, e o leitor só devolve linha completa e continua de onde parou", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "harness-tr-")), "sub", "r.jsonl");
    const reader = new TranscriptReader(path);
    expect(reader.read()).toEqual([]);
    const log = openTranscript(path);
    log.write([{ t: "text", text: "olá" }]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(reader.read()).toMatchObject([{ t: "text", text: "olá" }]);
    const { appendFileSync } = await import("node:fs");
    const full = Buffer.from(line({ t: "text", text: "ação" }) + "\n");
    const cut = full.indexOf(0xc3) + 1; // no meio do "ç"
    appendFileSync(path, full.subarray(0, cut));
    expect(reader.read()).toHaveLength(1);
    appendFileSync(path, full.subarray(cut));
    expect(reader.read()[1]).toMatchObject({ text: "ação" });
  });

  it("para de gravar no teto do arquivo e avisa uma vez só", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "harness-tr-")), "r.jsonl");
    const log = openTranscript(path, 300);
    for (let i = 0; i < 20; i++) log.write([{ t: "text", text: "x".repeat(50) }]);
    const events = new TranscriptReader(path).read();
    expect(events.length).toBeLessThan(8);
    expect(events.filter((e) => e.t === "note")).toHaveLength(1);
  });
});

describe("runAndRecord grava a transcrição ao lado do record", () => {
  const provider = (run: Provider["run"]): Provider => ({ id: "stub", available: async () => ({ ok: true, detail: "" }), run });
  const input = { agent: "dev", mode: "run" as const, task: "a tarefa", prompt: "papel + a tarefa", cwd: "/tmp" };

  it("tarefa, eventos do provider e fim; o .jsonl não casa com o filtro .json do leitor de records", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-tr-"));
    const record = await runAndRecord(dir, {
      ...input,
      provider: provider(async (i) => {
        i.onEvents?.([{ t: "text", text: "oi" }]);
        return { text: "oi", exitCode: 0, durationMs: 7, sessionId: "s1", tokensUsed: 9 };
      }),
    });
    const files = await readdir(dir);
    expect(files.filter((f) => f.endsWith(".json"))).toEqual([`${record.id}.json`]);
    expect(files).toContain(`${record.id}.jsonl`);
    expect(new TranscriptReader(join(dir, `${record.id}.jsonl`)).read()).toMatchObject([{ t: "user", text: "a tarefa" }, { t: "text", text: "oi" }, { t: "end", ok: true, ms: 7, tokens: 9 }]);
    const saved = JSON.parse(await readFile(join(dir, `${record.id}.json`), "utf8"));
    expect(saved).toMatchObject({ sessionId: "s1", cwd: "/tmp" });
  });

  it("provider sem stream de eventos (API) ganha thinking e texto no fim; erro lançado também fica registrado", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-tr-"));
    const r = await runAndRecord(dir, { ...input, provider: provider(async () => ({ text: "resposta", thinking: "hum", exitCode: 0, durationMs: 1 })) });
    expect(new TranscriptReader(join(dir, `${r.id}.jsonl`)).read().map((e) => e.t)).toEqual(["user", "thinking", "text", "end"]);
    const dir2 = await mkdtemp(join(tmpdir(), "harness-tr-"));
    await expect(runAndRecord(dir2, { ...input, provider: provider(async () => { throw new Error("spawn ENOENT"); }) })).rejects.toThrow("ENOENT");
    const file = (await readdir(dir2)).find((f) => f.endsWith(".jsonl"))!;
    expect(new TranscriptReader(join(dir2, file)).read().at(-1)).toMatchObject({ t: "end", ok: false, error: "spawn ENOENT" });
  });
});
