import { afterEach, describe, expect, it } from "vitest";
import { setColorEnabled, visibleWidth } from "../src/theme.js";
import { markdownLines } from "../src/tui/markdown.js";

afterEach(() => setColorEnabled(false));

describe("markdownLines", () => {
  it("tira as marcas e alinha a continuação do item embaixo do texto", () => {
    expect(markdownLines("## Título\n1. **um** com `código` longo\n   - filho", 16)).toEqual(["Título", "1. um com código", "   longo", "   - filho"]);
  });
  it("não mexe no que só parece marca", () => {
    for (const text of ["2 * 3 * 4", "__init__.py", "src/**/*.ts", "a*b*c"]) expect(markdownLines(text, 80)).toEqual([text]);
  });
  it("bloco de código fica literal", () => {
    expect(markdownLines("```ts\nconst a = **b**;\n```", 40)).toEqual(["  const a = **b**;"]);
  });
  it("tabela sai em colunas alinhadas e cabe na largura", () => {
    const table = "| Item | Situação |\n|---|---|\n| um | **feito** com uma explicação comprida |\n| dois | não |";
    const lines = markdownLines(table, 30);
    for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(30);
    expect(lines[0]).toMatch(/^Item +│ Situação/);
    expect(lines.join("\n")).not.toContain("**");
    expect(markdownLines(table, 8).every((l) => visibleWidth(l) <= 8)).toBe(true);
  });
  it("o estilo não muda a quebra, não vaza entre linhas e escape de fora não passa", () => {
    const text = "um **negrito bem comprido aqui** e `mais código` no fim \u001b[2Jx";
    const bare = markdownLines(text, 18);
    setColorEnabled(true);
    const colored = markdownLines(text, 18);
    expect(colored.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""))).toEqual(bare);
    for (const l of colored) if (l.includes("\x1b[")) expect(l.lastIndexOf("\x1b[0m")).toBe(l.lastIndexOf("\x1b["));
    expect(colored.join("")).not.toContain("\x1b[2J");
  });
});
