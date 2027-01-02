import { describe, expect, it } from "vitest";
import type { Connection, ConnectionGroup, Health } from "../src/connections/types.js";
import { visibleWidth } from "../src/theme.js";
import { applyConnectKey, initialConnectState, isBusy, updateRow, type ConnectState } from "../src/tui/connect/state.js";
import { renderConnect } from "../src/tui/connect/view.js";

const DOWN = "\u001b[B";
const ENTER = "\r";
const step = { label: "entrar na conta", command: "x login", run: async () => {} };
const connection = (id: string, group: ConnectionGroup, extra: Partial<Connection> = {}): Connection => ({
  id,
  label: id,
  group,
  check: async () => ({ state: "ok", detail: "" }),
  nextStep: ({ state }) => (state === "login" || state === "setup" ? step : undefined),
  test: async () => "respondeu",
  ...extra,
});
const ready: Health = { state: "ok", detail: "plano team" };
const loggedOut: Health = { state: "login", detail: "falta entrar na conta" };
const screen = (health: Record<string, Health | undefined>): ConnectState =>
  Object.entries(health).reduce((state, [id, h]) => updateRow(state, id, { health: h }), initialConnectState([connection("claude", "agent", { configure: { ...step, label: "modelo" } }), connection("codex", "agent"), connection("quadro", "board", { test: undefined })]));
const press = (state: ConnectState, ...keys: string[]) => keys.reduce<ReturnType<typeof applyConnectKey>>((at, key) => applyConnectKey(at.state, key), { state });

describe("teclas da tela de conexões", () => {
  it("o cursor vai sozinho à primeira pendência, e para de andar quando a pessoa escolhe", () => {
    expect(screen({ claude: ready, codex: loggedOut, quadro: ready }).selected).toBe(1);
    const chosen = press(screen({ claude: ready, codex: ready }), DOWN, DOWN, DOWN).state;
    expect(chosen.selected).toBe(2);
    expect(updateRow(chosen, "quadro", { health: ready }).selected).toBe(2);
    const acted = press(screen({ claude: loggedOut, codex: loggedOut, quadro: ready }), ENTER).state;
    expect(updateRow(acted, "claude", { health: ready }).selected).toBe(0);
  });

  it("Enter faz o que falta; com tudo pronto, testa", () => {
    expect(press(screen({ claude: loggedOut }), ENTER).intent).toEqual({ type: "step", step });
    expect(press(screen({ claude: ready }), ENTER).intent).toEqual({ type: "test" });
  });

  it("nada a fazer enquanto verifica, nem teste em quem não tem ou já está testando", () => {
    expect(press(screen({}), ENTER).intent).toBeUndefined();
    expect(press(screen({ quadro: ready }), DOWN, DOWN, "t").intent).toBeUndefined();
    const testing = updateRow(screen({ claude: ready }), "claude", { test: { state: "running", detail: "" } });
    expect(press(testing, "t").intent).toBeUndefined();
    expect(isBusy(testing)).toBe(true);
  });

  it("m ajusta só o que está conectado; r, p, Esc, q e Ctrl+C", () => {
    expect(press(screen({ claude: ready }), "m").intent?.type).toBe("step");
    expect(press(screen({ claude: loggedOut }), "m").intent).toBeUndefined();
    const removable = initialConnectState([connection("quadro", "board", { remove: step })]);
    expect(press(updateRow(removable, "quadro", { health: { ...loggedOut, linked: true } }), "x").intent?.type).toBe("step");
    expect(press(updateRow(removable, "quadro", { health: loggedOut }), "x").intent).toBeUndefined();
    expect(["r", "p", "\u001b", "q", "\u0003"].map((key) => press(screen({}), key).intent?.type)).toEqual(["refresh", "panel", "leave", "leave", "quit"]);
  });
});

describe("desenho da tela de conexões", () => {
  const draw = (state: ConnectState, width = 100, height = 40, insidePanel = false) => renderConnect(state, 0, { width, height }, insidePanel);

  it("diz o que falta, o comando que o Enter roda e como sair", () => {
    const out = draw(screen({ claude: loggedOut, codex: loggedOut, quadro: ready }));
    expect(out).toContain("Falta conectar uma IA.");
    expect(out).toContain("Enter vai rodar: x login");
    expect(out).toContain("Enter: entrar na conta");
    expect(out).toContain("p: abrir o painel");
    expect(out).toContain("Esc: sair");
    expect(draw(screen({ claude: ready, codex: loggedOut, quadro: ready }))).toContain("Pronto para trabalhar.");
  });

  it("aberta por cima do painel, só oferece voltar a ele", () => {
    const out = draw(screen({ claude: ready, codex: ready, quadro: ready }), 100, 40, true);
    expect(out).toContain("Esc: voltar ao painel");
    expect(out).not.toContain("abrir o painel");
  });

  it("o teste que falha aparece com o motivo", () => {
    const failed = updateRow(screen({ claude: ready }), "claude", { test: { state: "failed", detail: "limite de uso" } });
    expect(draw(failed)).toContain("claude não respondeu: limite de uso");
  });

  it("cabe em qualquer janela, com a linha escolhida sempre à vista", () => {
    const long = { state: "login" as const, detail: "detalhe ".repeat(40) };
    const state = { ...screen({ claude: long, codex: long, quadro: long }), selected: 2, error: "erro ".repeat(60) };
    for (const [width, height] of [[40, 16], [60, 20], [100, 24], [200, 50]]) {
      const lines = draw(state, width, height).split("\n");
      expect(lines.length).toBeLessThanOrEqual(height);
      expect(Math.max(...lines.map(visibleWidth))).toBeLessThanOrEqual(width);
      expect(lines.some((line) => line.includes("❯"))).toBe(true);
    }
  });
});
