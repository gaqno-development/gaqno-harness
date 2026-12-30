import { describe, expect, it } from "vitest";
import { essentialsOk, renderStatus, type ConnectionItem } from "../src/connect.js";

describe("renderStatus (pendências)", () => {
  const items: ConnectionItem[] = [
    { id: "claude-code", label: "Claude Code", ok: true, detail: "CLI claude no PATH" },
    { id: "ollama", label: "Ollama", ok: false, detail: "fora do ar", missing: "server" },
    { id: "jira", label: "Jira", ok: false, detail: "não configurado", missing: "config" },
  ];

  it("mostra conectado × pendente e conta as pendências", () => {
    const out = renderStatus(items);
    expect(out).toContain("Claude Code");
    expect(out).toContain("conectado");
    expect(out).toContain("pendente");
    expect(out).toContain("2 pendência(s)");
  });

  it("sem pendências, diz que está tudo conectado", () => {
    const out = renderStatus([items[0]]);
    expect(out).toContain("Tudo conectado");
  });
});

describe("essentialsOk (o que segura a entrada no dashboard)", () => {
  const item = (id: string, ok: boolean): ConnectionItem => ({ id, label: id, ok, detail: "" });
  it("uma IA + board ok bastam, mesmo com opcionais pendentes", () => {
    expect(essentialsOk([item("codex", true), item("openrouter", false), item("ollama", false), item("board", true)])).toBe(true);
  });
  it("sem IA ou sem board, não entra direto", () => {
    expect(essentialsOk([item("codex", false), item("board", true)])).toBe(false);
    expect(essentialsOk([item("codex", true), item("board", false)])).toBe(false);
  });
});
