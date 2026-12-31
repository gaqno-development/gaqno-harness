import { describe, expect, it } from "vitest";
import type { EpicProgress } from "../src/epics.js";
import { askMaestro, buildMaestroContext, parseMaestroActions, stripActions, agentsContext, runDispatches } from "../src/maestro.js";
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
  it("tarefa com vírgula chega inteira", () => {
    expect(parseMaestroActions("[[dispatch: agente=dev, epico=E-1, tarefa=Criar a grade, testar, e x=1, y=2]]")).toEqual([
      { agent: "dev", epic: "E-1", task: "Criar a grade, testar, e x=1, y=2" },
    ]);
    expect(parseMaestroActions("[[dispatch: agente=dev, tarefa=Revisar, agente=outro]]")).toEqual([{ agent: "dev", epic: undefined, task: "Revisar, agente=outro" }]);
  });
  it("tarefa com colchete chega inteira e some do texto", () => {
    for (const task of ["Corrigir itens[0] e [x]", "Corrigir itens[0]", "Tratar [[link]] do wiki", "Fechar o ] perdido", "Ler a[b[0]]"]) {
      const reply = `Vou.\n[[dispatch: agente=dev, epico=E-1, tarefa=${task}]]\n[[dispatch: agente=qa, epico=E-2, tarefa=Testar]]`;
      expect(parseMaestroActions(reply)).toEqual([
        { agent: "dev", epic: "E-1", task },
        { agent: "qa", epic: "E-2", task: "Testar" },
      ]);
      expect(stripActions(reply)).toBe("Vou.");
    }
  });
  it("campos fora de ordem e texto na mesma linha continuam valendo", () => {
    const reply = "A [[dispatch: tarefa=X, y, agente=dev]] B";
    expect(parseMaestroActions(reply)).toEqual([{ agent: "dev", epic: undefined, task: "X, y" }]);
    expect(stripActions(reply)).toBe("A  B");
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

describe("runDispatches: só anuncia o que aconteceu", () => {
  const act = (agent: string) => ({ agent, epic: "E-1", task: "tarefa" });
  it("agente que não existe é recusado com os nomes disponíveis, sem gastar o limite", async () => {
    const started: string[] = [];
    const notes = await runDispatches([act("tester"), act("dev"), act("qa"), act("dev")], ["dev", "qa"], async (a) => void started.push(a.agent));
    expect(started).toEqual(["dev", "qa"]);
    expect(notes[0]).toMatch(/não despachei \*\*tester\*\*.*Disponíveis: dev, qa/);
    expect(notes[1]).toContain("▶ despachei **dev** no E-1");
    expect(notes[3]).toMatch(/não despachei \*\*dev\*\*.*limite/);
  });
  it("agente que falha na partida não vira despachado", async () => {
    const [note] = await runDispatches([act("dev")], ["dev"], async () => { throw new Error("provider indisponível"); });
    expect(note).toContain("não começou: provider indisponível");
    expect(note).not.toContain("▶");
  });
  it("o Maestro recebe os nomes que valem", () => {
    expect(agentsContext(["dev", "qa"])).toContain("dev, qa");
    expect(agentsContext([])).toContain("não emita despacho");
  });
});
