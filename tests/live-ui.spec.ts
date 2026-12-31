import { describe, expect, it } from "vitest";
import { LiveHub, LiveSession } from "../src/live.js";
import { decorateScreen, initialLiveUi, liveKey, type LiveScreen } from "../src/tui/live-ui.js";
import { initialTuiState, type TuiState } from "../src/tui.js";
import type { RunRecord } from "../src/types.js";

const size = { width: 100, height: 30 };
const run = (over: Partial<RunRecord>): RunRecord => ({ id: "run-1", agent: "dev", provider: "claude-code", mode: "dispatch", epic: "DEMO-1", status: "running", task: "t", startedAt: "2026-01-01T00:00:00Z", durationMs: 0, exitCode: 0, output: "", ...over });
function setup(state: Partial<TuiState> = {}, records: RunRecord[] = []) {
  const hub = new LiveHub();
  const written: any[] = [];
  const session = new LiveSession({ hub, runId: "run-1", agent: "dev", epic: "DEMO-1" });
  session.connect({ write: (s) => written.push(JSON.parse(s)), end: () => {} }, "p");
  const ask = (id: string) => session.feed(JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } }) + "\n");
  const ctx: LiveScreen = { hub, state: { ...initialTuiState(), ...state }, records, size };
  const type = (keys: Iterable<string>, ui = initialLiveUi()) => {
    let taken = 0;
    for (const k of keys) {
      const next = liveKey(ui, k, ctx);
      if (next) (ui = next), taken++;
    }
    return { ui, taken };
  };
  return { hub, written, ask, ctx, type };
}

describe("foco do cartão", () => {
  it("digitando no Maestro ou no comando, nenhuma tecla é tomada", () => {
    for (const mode of ["input", "command"] as const) {
      const t = setup({ mode });
      t.ask("a");
      expect(t.type(["v", "m", "1", "\r"]).taken).toBe(0);
      expect(t.hub.pending()).toHaveLength(1);
    }
  });

  it("Ctrl+P abre o cartão, 1 e Enter aprovam, e a tela volta sozinha quando a fila acaba", () => {
    const t = setup();
    t.ask("a");
    expect(t.type(["1", "\r"]).taken).toBe(0); // sem foco, as teclas seguem para a tela
    const { ui } = t.type(["\u0010", "1", "\r"]);
    expect(t.written[1].response.response.behavior).toBe("allow");
    expect(decorateScreen("TELA", ui, t.ctx)).toBe("TELA");
  });

  it("Ctrl+C nunca é tomado, nem com o cartão aberto", () => {
    const t = setup();
    t.ask("a");
    const { ui } = t.type(["\u0010"]);
    expect(liveKey(ui, "\u0003", t.ctx)).toBeUndefined();
  });
});

describe("avisos em qualquer tela", () => {
  it("o contador aparece no topo e não é empurrado para fora por tela alta", () => {
    const t = setup();
    t.ask("a");
    t.ask("b");
    for (const view of ["board", "detail", "console", "thinking"] as const) {
      const out = decorateScreen(Array(60).fill("x").join("\n"), initialLiveUi(), { ...t.ctx, state: { ...t.ctx.state, view } }).split("\n");
      expect(out[0]).toContain("2 pedidos de permissão");
      expect(out.length).toBeLessThanOrEqual(size.height);
    }
  });

  it("codex rodando no épico: a tela diz que ele segue a própria política", () => {
    const t = setup({ view: "detail", detailKey: "DEMO-9" }, [run({ epic: "DEMO-9", provider: "codex" })]);
    expect(decorateScreen("TELA", initialLiveUi(), t.ctx)).toContain("própria política");
    expect(t.type(["m"]).ui.notice).toContain("codex");
  });
});

describe("mensagem ao agente em execução", () => {
  it("m no épico abre a linha, Enter envia para a sessão viva", () => {
    const t = setup({ view: "detail", detailKey: "DEMO-1" }, [run({})]);
    const { ui } = t.type(["m", ..."olá a 1"]);
    expect(decorateScreen("TELA", ui, t.ctx)).toContain("olá a 1");
    const sent = t.type(["\r"], ui).ui;
    expect(t.written[1].message.content).toBe("olá a 1");
    expect(sent.message).toBeUndefined();
  });

  it("se a sessão acabou enquanto a pessoa escrevia, o texto não se perde", () => {
    const t = setup({ view: "detail", detailKey: "DEMO-1" }, [run({})]);
    const { ui } = t.type(["m", ..."oi"]);
    t.hub.close();
    const after = t.type(["\r"], ui).ui;
    expect(after.message?.text).toBe("oi");
    expect(after.notice).toContain("não foi entregue");
  });
});

describe("nada decide por acidente", () => {
  const paste = (text: string) => ["\u001b[200~", ...text, "\u001b[201~"];

  it("texto colado não responde o cartão", () => {
    const t = setup();
    t.ask("a");
    const { ui } = t.type(["\u0010", ...paste("1\r")]);
    expect(t.hub.pending()).toHaveLength(1);
    expect(ui.permission.choice).toBeUndefined();
    t.type(["1", "\r"], ui); // depois da colagem, a mão volta a valer
    expect(t.hub.pending()).toHaveLength(0);
  });

  it("várias linhas coladas entram no motivo e na mensagem sem enviar", () => {
    const t = setup({ view: "detail", detailKey: "DEMO-1" }, [run({})]);
    expect(t.type(["m", ...paste("um\rdois")]).ui.message?.text).toBe("um dois");
    t.ask("a");
    expect(t.type(["\u0010", "3", "\r", ...paste("fora\rdo escopo")]).ui.permission.reason).toBe("fora do escopo");
    expect(t.hub.pending()).toHaveLength(1);
  });

  it("com o motivo da rejeição ou uma pergunta aberta na tela, v e m são texto dela", () => {
    const prompt = { action: "reject", stage: "reason", reason: "", run: {} } as never;
    for (const state of [{ detailUi: { key: "DEMO-1", tab: 2, scroll: 0, prompt } }, { confirm: { kind: "quit", count: 1 } }] as Partial<TuiState>[]) {
      const t = setup({ view: "detail", detailKey: "DEMO-1", ...state }, [run({})]);
      t.ask("a");
      expect(t.type(["\u0010", "v", "m"]).taken).toBe(0);
    }
  });
});
