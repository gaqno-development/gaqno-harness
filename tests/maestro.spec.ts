import { describe, expect, it } from "vitest";
import type { EpicProgress } from "../src/epics.js";
import { askMaestro, buildMaestroContext, parseMaestroActions, stripActions } from "../src/maestro.js";
import type { Provider } from "../src/types.js";

const epics: EpicProgress[] = [
  {
    epic: {
      key: "MTPLK-2464",
      summary: "Nova tela de Campanhas",
      status: "Em desenvolvimento",
      type: "Epic",
      category: "indeterminate",
      created: "2026-12-05T10:00:00.000Z",
    },
    childrenTotal: 10,
    childrenDone: 2,
    eta: "2027-01-14T10:00:00.000Z",
  },
];

describe("buildMaestroContext (o retrato vivo)", () => {
  it("traz épico com progresso, início, ETA e o agente que está trabalhando", () => {
    const ctx = buildMaestroContext({
      epics,
      records: [
        {
          id: "1",
          agent: "dev",
          provider: "claude-code",
          mode: "dispatch",
          epic: "MTPLK-2464",
          status: "running",
          task: "montar a grade",
          startedAt: new Date(Date.now() - 90_000).toISOString(),
          durationMs: 0,
          exitCode: 0,
          output: "",
        },
      ],
      now: Date.now(),
    });
    expect(ctx).toContain("MTPLK-2464");
    expect(ctx).toContain("2/10 filhas");
    expect(ctx).toContain("início 05/12");
    expect(ctx).toContain("ETA 14/01");
    expect(ctx).toContain("AGENTES TRABALHANDO AGORA: 1");
    expect(ctx).toContain("há 90s");
  });
});

describe("parseMaestroActions / stripActions", () => {
  it("extrai despachos da resposta e limpa o texto", () => {
    const reply = "Vou despachar.\n[[dispatch: agente=dev, epico=MTPLK-2464, tarefa=Montar a grade de campanhas]]";
    expect(parseMaestroActions(reply)).toEqual([{ agent: "dev", epic: "MTPLK-2464", task: "Montar a grade de campanhas" }]);
    expect(stripActions(reply)).toBe("Vou despachar.");
  });
  it("sem linha de dispatch, nenhuma ação", () => {
    expect(parseMaestroActions("tudo sob controle")).toEqual([]);
  });
});

describe("askMaestro", () => {
  const stub = (text: string, exitCode = 0): Provider => ({
    id: "stub",
    available: async () => ({ ok: true, detail: "" }),
    run: async () => ({ text, exitCode, durationMs: 1 }),
  });

  it("monta o prompt com retrato + histórico e devolve resposta limpa com ações", async () => {
    let seenPrompt = "";
    const provider: Provider = {
      id: "stub",
      available: async () => ({ ok: true, detail: "" }),
      run: async (input) => {
        seenPrompt = input.prompt;
        return { text: "Está em 2/10.\n[[dispatch: agente=dev, epico=MTPLK-2464, tarefa=X]]", exitCode: 0, durationMs: 1 };
      },
    };
    const out = await askMaestro("como está?", [{ role: "user", text: "oi" }], "RETRATO", { provider, agentPrompt: "Você é o Maestro.", skills: [] });
    expect(seenPrompt).toContain("RETRATO");
    expect(seenPrompt).toContain("USUÁRIO: como está?");
    expect(out.reply).toBe("Está em 2/10.");
    expect(out.actions).toHaveLength(1);
  });

  it("provedor com exit != 0 vira erro claro", async () => {
    await expect(askMaestro("oi", [], "ctx", { provider: stub("falhou", 1), agentPrompt: "M", skills: [] })).rejects.toThrow(/exit 1/);
  });
});
