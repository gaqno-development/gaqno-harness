import { readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { visibleWidth } from "../src/theme.js";
import { claudeParser, openTranscript, TranscriptReader, type TranscriptEvent } from "../src/transcript.js";
import { applyKey, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";
import { continueRun, SessionStore, withMaestroTranscript } from "../src/tui/session-data.js";
import { sessionItems } from "../src/tui/session-model.js";
import { sanitizeTerminal, sessionKeyContext, wrapCells } from "../src/tui/session-view.js";
import type { Provider, RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const UP = "\u001b[A";
const DOWN = "\u001b[B";
const PGUP = "\u001b[5~";
const PGDN = "\u001b[6~";
const ESC = "\u001b";
const fixture = readFileSync(new URL("./fixtures/claude-subagent.jsonl", import.meta.url), "utf8");
const parser = claudeParser();
const withSub: TranscriptEvent[] = [{ t: "user", text: "ler o arquivo" }, ...fixture.split("\n").flatMap((l) => parser.push(l))];

const rec = (id: string, p: Partial<RunRecord> = {}): RunRecord => ({
  id, agent: id, provider: "claude-code", mode: "run", task: `tarefa ${id}`, startedAt: "2026-12-30T11:59:00.000Z", updatedAt: "2026-12-30T11:59:50.000Z",
  durationMs: 2_000, exitCode: 0, output: "saída", status: "done", sessionId: `s-${id}`, ...p,
});
const data = (records: RunRecord[], transcripts: Record<string, TranscriptEvent[]> = {}, main: TranscriptEvent[] = []): TuiData => ({ records: [], commits: [], sessions: { records, transcripts, main } });
const SHIFT_TAB = "\u001b[Z";
const session = (): TuiState => applyKey(initialTuiState(), SHIFT_TAB, []).state;
const press = (d: TuiData, s: TuiState, keys: string[], w = 100, h = 30) => {
  let result = { state: s } as ReturnType<typeof applyKey>;
  for (const k of keys) result = applyKey(result.state, k, [], { session: sessionKeyContext(d, result.state, NOW, w, h) });
  return result;
};
const draw = (d: TuiData, s: TuiState, w = 100, h = 30) => renderTui(d, s, NOW, w, h);

describe("itens da lista (main e agentes)", () => {
  it("main primeiro, depois quem roda, depois os recentes do mais novo pro mais velho", () => {
    const items = sessionItems(data([rec("velho", { startedAt: "2026-12-30T10:00:00.000Z" }), rec("novo", { startedAt: "2026-12-30T11:00:00.000Z" }), rec("vivo", { status: "running", startedAt: "2026-12-30T09:00:00.000Z" })]), "main", 0, NOW);
    expect(items.map((i) => i.name)).toEqual(["main", "vivo", "novo", "velho"]);
  });

  it("subagente aninhado: aberto enquanto o run roda ou está aberto, resumido em número quando não", () => {
    const d = data([rec("dev")], { dev: withSub });
    const closed = sessionItems(d, "main", 0, NOW);
    expect(closed.map((i) => i.id)).toEqual(["main", "dev"]);
    expect(closed[1].hiddenSubagents).toBe(1);
    const open = sessionItems(d, "dev", 0, NOW);
    expect(open[2]).toMatchObject({ id: "dev::toolu_agent1", name: "general-purpose", task: "Ler a.txt", depth: 1, status: "done", tokens: 1200 });
  });

  it("subagente que ficou rodando num run encerrado aparece interrompido, não rodando pra sempre", () => {
    const events: TranscriptEvent[] = [{ t: "subagent", id: "a", task: "x", status: "running" }];
    expect(sessionItems(data([rec("dev", { cancelled: true })], { dev: events }), "dev", 0, NOW)[2].status).toBe("cancelled");
  });

  it("continuação é a mesma conversa: um item só, com o estado do último run e tokens somados", () => {
    const items = sessionItems(data([rec("a", { tokensUsed: 100 }), rec("b", { continues: "a", status: "running", tokensUsed: 50, startedAt: "2026-12-30T11:59:30.000Z" })]), "main", 0, NOW);
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({ id: "a", task: "tarefa a", status: "running", tokens: 150 });
  });

  it("o agente aberto continua na lista mesmo quando sai dos recentes", () => {
    const many = Array.from({ length: 30 }, (_, i) => rec(`r${i}`, { startedAt: new Date(NOW - i * 60_000).toISOString() }));
    const items = sessionItems(data(many), "r29", 0, NOW);
    expect(items.some((i) => i.id === "r29")).toBe(true);
    expect(items.length).toBeLessThan(12);
  });
});

describe("teclas da view de sessão", () => {
  const d = data([rec("dev"), rec("rafa", { status: "running" })], { dev: withSub });

  it("Tab alterna board e sessão, e o rascunho não vaza pro board", () => {
    const s = press(d, session(), ["o", "i"]).state;
    expect(s.view).toBe("session");
    expect(s.input).toBe("oi");
    const board = press(d, s, ["\t"]).state;
    expect(board).toMatchObject({ view: "board", input: "" });
    expect(applyKey(board, SHIFT_TAB, []).state).toMatchObject({ view: "session", input: "oi" });
  });

  it("↓ vazio desce pra lista, ↑/↓ escolhe, Enter abre, Esc volta ao main", () => {
    let s = press(d, session(), [DOWN]).state;
    expect(s.session).toMatchObject({ focus: "list", cursor: "main" });
    s = press(d, s, [DOWN, DOWN, "\r"]).state;
    expect(s.session).toMatchObject({ open: "dev", focus: "input" });
    s = press(d, s, [DOWN, DOWN, "\r"]).state;
    expect(s.session.open).toBe("dev::toolu_agent1");
    s = press(d, s, [ESC]).state;
    expect(s.session).toMatchObject({ open: "main", focus: "input" });
    expect(press(d, s, [DOWN, UP]).state.session.focus).toBe("input");
  });

  it("com texto no input, ↑/↓ não rouba o foco; digitar na lista volta pro input", () => {
    const s = press(d, session(), ["a", DOWN, UP]).state;
    expect(s.session.focus).toBe("input");
    expect(s.input).toBe("a");
    const back = press(d, session(), [DOWN, "q"]).state;
    expect(back).toMatchObject({ input: "q", quit: false });
    expect(back.session.focus).toBe("input");
  });

  it("Esc com texto limpa antes; só o segundo Esc volta ao main (o texto não muda de destinatário)", () => {
    const open = press(d, session(), [DOWN, DOWN, "\r", "x"]).state;
    const once = press(d, open, [ESC]).state;
    expect(once.input).toBe("");
    expect(once.session.open).toBe("rafa");
    expect(press(d, once, [ESC]).state.session.open).toBe("main");
  });

  it("no main, Enter fala com o Maestro e a navegação continua livre", () => {
    const r = press(d, session(), ["o", "i", "\r"]);
    expect(r.submit).toBe("oi");
    expect(r.session).toBeUndefined();
    expect(r.state.mode).toBe("nav");
  });

  it("agente terminado: Enter continua a conversa dele", () => {
    const r = press(d, session(), [DOWN, DOWN, DOWN, "\r", "o", "k", "\r"]);
    expect(r.session).toEqual({ runId: "dev", message: "ok" });
    expect(r.submit).toBeUndefined();
    expect(r.state.input).toBe("");
  });

  it("em execução, provider sem retomada, sem sessão e subagente: não envia, avisa e preserva o texto", () => {
    const cases: [TuiData, string, RegExp][] = [
      [data([rec("dev", { status: "running" })]), "dev", /não recebe mensagem/],
      [data([rec("dev", { provider: "openrouter" })]), "dev", /openrouter/],
      [data([rec("dev", { sessionId: undefined })]), "dev", /não guardou a sessão/],
      [data([rec("dev")], { dev: withSub }), "dev::toolu_agent1", /subagente/],
    ];
    for (const [cd, open, reason] of cases) {
      const s = { ...session(), session: { ...session().session, open } };
      const r = press(cd, s, ["o", "k", "\r"]);
      expect(r.session).toBeUndefined();
      expect(r.submit).toBeUndefined();
      expect(r.state.input).toBe("ok");
      expect(r.state.session.notice).toMatch(reason);
      expect(draw(cd, s)).toMatch(reason);
    }
  });

  it("enquanto um envio está em curso, o segundo Enter não manda de novo", () => {
    const s = { ...session(), session: { ...session().session, open: "dev", sending: "dev" } };
    expect(press(d, s, ["x", "\r"]).session).toBeUndefined();
  });
});

describe("a tela da sessão", () => {
  it("a última coluna fica livre: o ESC[K do redraw comeria a letra dela", () => {
    const d = data([rec("dev")], {}, [{ t: "user", text: "palavra ".repeat(60) }, { t: "text", text: "x".repeat(300) }]);
    for (const w of [130, 80, 40]) for (const l of draw(d, session(), w).split("\n")) expect(visibleWidth(l)).toBeLessThan(w);
  });
  it("transcrição em cima (ferramenta numa linha, resultado embaixo), input e lista embaixo", () => {
    const s = { ...session(), session: { ...session().session, open: "dev::toolu_agent1" } };
    const out = draw(data([rec("dev")], { dev: withSub }), s);
    const at = (t: string) => out.split("\n").findIndex((l) => l.includes(t));
    expect(at("⏺ Read: a.txt")).toBeGreaterThan(-1);
    expect(at("⎿")).toBe(at("⏺ Read: a.txt") + 1);
    expect(out).toContain("texto do subagente");
    expect(out.split("\n").findIndex((l) => l.includes("❯") && l.includes("▌"))).toBeGreaterThan(at("⎿"));
    expect(at("main")).toBeGreaterThan(at("⎿"));
  });

  it("o texto do subagente não aparece na transcrição do pai; o retorno dele vira um resumo", () => {
    const out = draw(data([rec("dev")], { dev: withSub }), { ...session(), session: { ...session().session, open: "dev" } });
    expect(out).toContain("⏺ Agent: Ler a.txt");
    expect(out).toContain("O arquivo diz ola mundo.");
    expect(out).not.toContain("raciocinio do subagente");
    expect(out).not.toContain("texto do subagente");
  });

  it("segue o fim ao vivo; PgUp pausa e linha nova não mexe na tela; PgDn até o fim retoma", () => {
    const events: TranscriptEvent[] = Array.from({ length: 100 }, (_, i) => ({ t: "text", text: `mensagem ${i};` }));
    const d = data([], {}, events);
    const s = session();
    expect(draw(d, s)).toContain("mensagem 99;");
    const paused = press(d, s, [PGUP]).state;
    const before = draw(d, paused);
    expect(before).not.toContain("mensagem 99;");
    expect(before).toContain("pausado");
    const firstLine = (o: string) => o.split("\n")[1];
    events.push({ t: "text", text: "mensagem 100;" });
    expect(firstLine(draw(d, paused))).toBe(firstLine(before));
    const resumed = press(d, paused, [PGDN, PGDN]).state;
    expect(resumed.session.top).toBeUndefined();
    expect(draw(d, resumed)).toContain("mensagem 100;");
  });

  it("o quadro cabe na altura e na largura, também em tela pequena e com caractere largo", () => {
    const events: TranscriptEvent[] = [{ t: "text", text: "漢字".repeat(200) }, { t: "tool", id: "1", name: "Bash", summary: `Bash: ${"x".repeat(300)}` }];
    const d = data(Array.from({ length: 20 }, (_, i) => rec(`agente-${i}`, { task: "t".repeat(200) })), {}, events);
    for (const [w, h] of [[100, 30], [40, 12], [30, 8], [200, 60]]) {
      const lines = draw(d, session(), w, h).split("\n");
      expect(lines.length).toBeLessThanOrEqual(h);
      for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(w);
    }
    for (const l of wrapCells("漢字".repeat(20), 10)) expect([...l].length).toBeLessThanOrEqual(5);
  });

  it("sequência de escape e controle vindos de ferramenta nunca chegam no terminal", () => {
    const evil = "a\u001b[2Jb\u001b]0;titulo\u0007c\u001bPdcs\u001b\\d\u009b31me\rf\u0008g\u202eh\u001b(0i\tj\u001b";
    expect(sanitizeTerminal(evil)).toBe("abcdefghi  j");
    const events: TranscriptEvent[] = [
      { t: "tool", id: "1", name: "Bash", summary: `Bash: ${evil}` },
      { t: "result", id: "1", text: evil, lines: 1 },
      { t: "text", text: evil },
      { t: "subagent", id: "s", name: evil, task: evil, status: "running" },
      { t: "end", ok: false, error: evil },
    ];
    const out = draw(data([rec("dev", { agent: evil, task: evil, activity: evil, status: "running" })], { dev: events }), { ...session(), session: { ...session().session, open: "dev" } });
    // eslint-disable-next-line no-control-regex
    expect(out.replace(/\n/g, "")).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]/);
  });

  it("run anterior à transcrição mostra o que o record guardou, e diz isso", () => {
    const out = draw(data([rec("dev", { output: "entrega antiga" })]), { ...session(), session: { ...session().session, open: "dev" } });
    expect(out).toContain("entrega antiga");
    expect(out).toContain("sem transcrição");
  });
});

describe("dados da sessão", () => {
  const fake = (seen: unknown[]): Provider => ({
    id: "claude-code", resumable: true, available: async () => ({ ok: true, detail: "" }),
    run: async (i) => { seen.push({ prompt: i.prompt, resume: i.resume, cwd: i.cwd, model: i.model }); return { text: "continuei", exitCode: 0, durationMs: 1, sessionId: "s2" }; },
  });

  it("continueRun retoma a última sessão da conversa, no mesmo diretório, num record novo ligado ao anterior", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-ses-"));
    await writeFile(join(dir, "a.json"), JSON.stringify(rec("a", { cwd: "/tmp", model: "m", epic: "E-1" })));
    const seen: unknown[] = [];
    await continueRun(dir, "a", "e agora?", { getProvider: () => fake(seen) });
    await vi.waitFor(() => expect(new SessionStore(dir).load("a").records.find((r) => r.continues)?.status).toBe("done"), 5_000);
    expect(seen).toEqual([{ prompt: "e agora?", resume: "s-a", cwd: "/tmp", model: "m" }]);
    const store = new SessionStore(dir);
    const loaded = store.load("a");
    expect(loaded.records.find((r) => r.continues === "a")).toMatchObject({ task: "e agora?", epic: "E-1", sessionId: "s2", status: "done" });
    const out = draw({ records: [], commits: [], sessions: loaded }, { ...session(), session: { ...session().session, open: "a" } });
    expect(out).toContain("e agora?");
    expect(out).toContain("continuei");
  });

  it("continueRun recusa run em execução no disco e provider indisponível, sem criar record", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-ses-"));
    await writeFile(join(dir, "a.json"), JSON.stringify(rec("a", { status: "running", updatedAt: new Date().toISOString() })));
    await expect(continueRun(dir, "a", "x", { getProvider: () => fake([]) })).rejects.toThrow(/não recebe mensagem/);
    await writeFile(join(dir, "a.json"), JSON.stringify(rec("a")));
    await expect(continueRun(dir, "a", "x", { getProvider: () => ({ ...fake([]), available: async () => ({ ok: false, detail: "fora do PATH" }) }) })).rejects.toThrow(/fora do PATH/);
    expect(new SessionStore(dir).load("main").records).toHaveLength(1);
  });

  it("record lido no meio da escrita não some da lista: vale o último bom", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-ses-"));
    await writeFile(join(dir, "a.json"), JSON.stringify(rec("a")));
    const store = new SessionStore(dir);
    expect(store.load("main").records).toHaveLength(1);
    await writeFile(join(dir, "a.json"), "");
    expect(store.load("main").records).toHaveLength(1);
  });

  it("a conversa com o Maestro vira transcrição: mensagem na hora, ferramentas ao vivo, resposta final ou erro", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "harness-ses-")), "main.jsonl");
    const read = () => new TranscriptReader(path).read();
    const pending = withMaestroTranscript(openTranscript(path), "oi", async (onEvents) => {
      onEvents([{ t: "tool", id: "1", name: "Read", summary: "Read: x" }, { t: "text", text: "ok [[dispatch: agente=dev, tarefa=x]]" }]);
      return "ok\n▶ despachei dev";
    });
    expect(read()[0]).toMatchObject({ t: "user", text: "oi" });
    await pending;
    expect(read().map((e) => e.t)).toEqual(["user", "tool", "text"]);
    expect(read()[2]).toMatchObject({ text: "ok\n▶ despachei dev" });
    await expect(withMaestroTranscript(openTranscript(path), "de novo", async () => { throw new Error("sem provedor"); })).rejects.toThrow();
    expect(read().at(-1)).toMatchObject({ t: "end", ok: false, error: "sem provedor" });
  });
});

describe("sessão ligada ao resto da TUI", () => {
  const running = rec("dev", { status: "running", sessionId: "s1" });
  const talking = (live: string[]): TuiData => { const d = data([running]); return { ...d, sessions: { ...d.sessions!, live } }; };
  const opened = (d: TuiData) => press(d, session(), ["\u001b[B", "\u001b[B", "\r"]).state;

  it("agente em execução com canal vivo recebe a mensagem; sem canal, o texto fica e o motivo aparece", () => {
    const d = talking(["dev"]);
    expect(press(d, opened(d), ["o", "i", "\r"]).session).toEqual({ runId: "dev", message: "oi", live: "dev" });
    const mute = talking([]);
    const blocked = press(mute, opened(mute), ["o", "i", "\r"]);
    expect(blocked.session).toBeUndefined();
    expect(blocked.state.input).toBe("oi");
    expect(blocked.state.session.notice).toContain("não enviado");
  });

  it("colagem com Tab, Esc e Enter vira texto: não navega nem envia", () => {
    const d = talking(["dev"]);
    const r = press(d, opened(d), ["\u001b[200~", "a", "\t", "\r", "b", "\u001b[201~"]);
    expect(r.session).toBeUndefined();
    expect(r.state).toMatchObject({ view: "session", mode: "nav" });
    expect(r.state.input.startsWith("a")).toBe(true);
    expect(r.state.input.endsWith("b")).toBe(true);
  });

  it("x na lista pergunta antes de cancelar, e só s confirma", () => {
    const d = talking(["dev"]);
    const asked = press(d, session(), ["\u001b[B", "\u001b[B", "x"]);
    expect(draw(d, asked.state)).toContain("Cancelar?");
    expect(press(d, asked.state, ["n"]).cancel).toBeUndefined();
    expect(press(d, asked.state, ["s"]).cancel).toBe("dev");
  });

  it("run cujo dono morreu aparece interrompido, não rodando", () => {
    expect(sessionItems(data([rec("dev", { status: "running", orphan: true })]), "main", 0, NOW)[1].status).toBe("cancelled");
  });

  it("o quadro cabe na altura com o input em várias linhas", () => {
    const d = talking(["dev"]);
    const s = { ...opened(d), input: "palavra ".repeat(80) };
    for (const h of [12, 24, 40]) expect(draw(d, s, 60, h).split("\n").length).toBeLessThanOrEqual(h);
  });

  it("Ctrl+C com agente trabalhando pergunta; o segundo sai; sem agente, sai direto", () => {
    const s = session();
    const asked = applyKey(s, "\u0003", [], { liveRuns: 1 }).state;
    expect(asked.quit).toBe(false);
    expect(draw(talking([]), asked)).toContain("Sair interrompe 1 agente");
    expect(applyKey(asked, "\u0003", [], { liveRuns: 1 }).state.quit).toBe(true);
    expect(applyKey(asked, "x", [], { liveRuns: 1 }).state).toMatchObject({ quit: false, confirm: undefined });
    expect(applyKey(s, "\u0003", []).state.quit).toBe(true);
  });
});
