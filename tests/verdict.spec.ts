import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildMaestroContext } from "../src/maestro.js";
import { runAndRecord } from "../src/run.js";
import type { Provider, RunRecord } from "../src/types.js";
import { deliverySummary, parseVerdict } from "../src/verdict.js";

describe("parseVerdict", () => {
  it.each([
    "**APROVADO.** O commit `abc1234` não tem achado grave.",
    "**APROVADO** para `abc1234`. Nenhum P1.",
    "**PARECER: APROVADO** no commit `abc1234`.",
    "APROVADO: abc1234 está pronto.",
    "Leitura concluída.\n\n## Veredito: aprovado",
    "Relatório.\n\n**Parecer sobre a API:** APROVADO",
  ])("aprovado: %s", (text) => expect(parseVerdict(text)).toBe("aprovado"));

  it.each([
    "**MUDANÇAS: falta o critério 4.**",
    "Comece por Selos.\n\n**Parecer sobre o WIP: MUDANÇAS.** Aproveite só `src/codes`.",
    "Achados acima.\n\n**MUDANÇAS**",
    "MUDANÇAS PEDIDAS: corrija o teste.",
    // "Bloqueado" ao lado de "mudanças" diz que a entrega não passa: o que falta é a correção.
    "# PARECER: MUDANÇAS · BLOQUEADO",
    "BLOQUEADO: dois critérios falham.\n\nParecer: **MUDANÇAS**. Comece por `a.ts:44`.",
  ])("mudanças: %s", (text) => expect(parseVerdict(text)).toBe("mudanças"));

  it.each([
    "**BLOQUEADO:** reconecte o banco e reenvie.",
    "BLOQUEADO",
    "BLOQUEADO: só volta a APROVADO depois do login.",
  ])("bloqueado: %s", (text) => expect(parseVerdict(text)).toBe("bloqueado"));

  it.each([
    ["vazia", ""],
    ["só relato", "Corrigi o teste e a suíte passou."],
    ["cita aprovado na frase", "O PR 12 já foi APROVADO pelo time; falta mesclar."],
    ["começa pela palavra em minúscula", "Aprovado o plano, comecei pelo teste."],
    ["cita a instrução", "APROVADO ou MUDANÇAS: é assim que o revisor fecha."],
    ["negação", "Parecer: não aprovado"],
    ["condição", "APROVADO só depois de corrigir o P1."],
    ["pergunta", "APROVADO? Ainda não sei."],
    ["ressalva", "APROVADO com ressalvas no critério 2."],
    ["item de lista", "- APROVADO: critério 1\n- critério 2 sem prova"],
    ["tabela", "| Critério | Veredito |\n|---|---|\n| Aprovado | APROVADO |"],
    ["trecho de código", "Formato pedido:\n```\nAPROVADO\n```"],
    ["citação", "> APROVADO: parecer da rodada anterior"],
    ["título de seção", "MUDANÇAS:\n- troquei o filtro"],
    ["palavra maior", "APROVADOS: 3 cards"],
  ])("sem veredito: %s", (_, text) => expect(parseVerdict(text)).toBe("sem veredito"));

  it("um aprovado não esconde o bloqueio dito em outra linha", () => {
    expect(parseVerdict("**APROVADO** no código.\n\nBLOQUEADO: a homologação não rodou.")).toBe("bloqueado");
    expect(parseVerdict("APROVADO: a API. O painel fica em MUDANÇAS.")).toBe("mudanças");
  });
});

describe("deliverySummary", () => {
  it("é a primeira frase útil, numa linha, sem markdown e com teto", () => {
    expect(deliverySummary("# Relatório\n\n---\n**APROVADO.** O commit `abc` está\nlimpo.")).toBe("APROVADO. O commit abc está");
    expect(deliverySummary("# PARECER: MUDANÇAS")).toBe("PARECER: MUDANÇAS");
    expect(deliverySummary("_Pronto:_ `source_urls` usa __init__.")).toBe("Pronto: source_urls usa init.");
    expect(deliverySummary("x".repeat(500))).toHaveLength(160);
    expect(deliverySummary("  \n")).toBe("");
  });
});

describe("o run gravado", () => {
  const run = async (provider: Partial<Provider>) => {
    const runsDir = await mkdtemp(join(tmpdir(), "harness-veredito-"));
    const input = { agent: "revisor", provider: { id: "fake", available: async () => ({ ok: true, detail: "" }), ...provider } as Provider, mode: "dispatch" as const, task: "revisar", prompt: "p", cwd: "/tmp/exemplo-wt" };
    const { id } = await runAndRecord(runsDir, input).catch(async () => ({ id: (await import("node:fs")).readdirSync(runsDir).find((f) => f.endsWith(".json"))!.replace(/\.json$/, "") }));
    return JSON.parse(await readFile(join(runsDir, `${id}.json`), "utf8")) as RunRecord;
  };
  const answers = (text: string, exitCode = 0): Partial<Provider> => ({ run: async () => ({ text, exitCode, durationMs: 1 }) });

  it("leva veredito, resumo e worktree, com o status de execução à parte", async () => {
    expect(await run(answers("**MUDANÇAS.** Falta o teste.\n\nDetalhes."))).toMatchObject({ status: "done", exitCode: 0, verdict: "mudanças", summary: "MUDANÇAS. Falta o teste.", cwd: "/tmp/exemplo-wt" });
  });
  it("agente que falhou não deixa veredito: a resposta dele não é a final", async () => {
    expect(await run(answers("APROVADO: parcial", 1))).toMatchObject({ exitCode: 1, verdict: "sem veredito" });
    expect(await run({ run: async () => { throw new Error("caiu"); } })).toMatchObject({ exitCode: 1, verdict: "sem veredito", summary: "[erro] caiu" });
  });
});

describe("RUNS RECENTES no retrato", () => {
  const record = (partial: Partial<RunRecord>): RunRecord => ({ id: "1", agent: "revisor", provider: "fake", mode: "dispatch", epic: "DEMO-1", task: "revisar", startedAt: "2026-12-31T00:00:00.000Z", durationMs: 1, exitCode: 0, output: "x", ...partial });
  const recent = (r: RunRecord) => buildMaestroContext({ records: [r] }).split("RUNS RECENTES:\n")[1].split("\n\n")[0];

  it("mostra os três campos sem trocar o status de execução", () => {
    expect(recent(record({ verdict: "mudanças", summary: "Falta o teste.", cwd: "/tmp/exemplo-wt" }))).toBe(
      "- revisor via fake · ok · épico DEMO-1 · revisar\n    veredito: mudanças · worktree: /tmp/exemplo-wt · resumo: Falta o teste.",
    );
  });
  it("run antigo, sem os campos, aparece como não registrado e nunca como aprovado", () => {
    expect(recent(record({ output: "**APROVADO.**" }))).toBe(
      "- revisor via fake · ok · épico DEMO-1 · revisar\n    veredito: não registrado · worktree: não registrada · resumo: não registrado",
    );
  });
});
