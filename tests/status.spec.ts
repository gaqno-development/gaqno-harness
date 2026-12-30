import { describe, expect, it } from "vitest";
import { renderStatus, type ConnectionItem } from "../src/connect.js";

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
