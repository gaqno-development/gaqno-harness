import { describe, expect, it } from "vitest";
import { appendIdeia, ideiasContext, parseIdeias, renderIdeias } from "../src/ideias.js";

describe("IDEIAS do harness", () => {
  it("append cria o arquivo com cabeçalho e a entrada parseável", () => {
    const md = appendIdeia("", { titulo: "Fila de atenção", observacao: "Runs parados somem no board", impacto: "alto", esforco: "baixo" }, new Date("2026-12-30T12:00:00Z"));
    const entries = parseIdeias(md);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ titulo: "Fila de atenção", observacao: "Runs parados somem no board", impacto: "alto", esforco: "baixo", estado: "nova" });
    const md2 = appendIdeia(md, { titulo: "Segunda", observacao: "outra" }, new Date("2026-12-30T12:00:00Z"));
    expect(parseIdeias(md2)).toHaveLength(2);
    expect(md2).toContain("atualizado: 2026-12-30");
  });

  it("render lista e o contexto do Maestro só leva as abertas", () => {
    const md = appendIdeia("", { titulo: "Aberta", observacao: "x" }, new Date());
    const withClosed = md + "\n## Velha\n- observação: y\n- impacto: baixo · esforço: baixo\n- estado: descartada\n";
    const entries = parseIdeias(withClosed);
    expect(renderIdeias(entries)).toContain("Aberta");
    const ctx = ideiasContext(entries);
    expect(ctx).toContain("Aberta");
    expect(ctx).not.toContain("Velha");
  });
});
