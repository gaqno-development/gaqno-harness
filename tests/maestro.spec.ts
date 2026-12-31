import { describe, expect, it } from "vitest";
import type { EpicProgress } from "../src/epics.js";
import { askMaestro, buildMaestroContext, parseMaestroActions, stripActions, agentsContext, runDispatches, agentDoneMessage, excerpt, resolveTarget, workdirFor } from "../src/maestro.js";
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
    const notes = await runDispatches([act("tester"), act("dev"), act("qa"), ...Array.from({ length: 11 }, () => act("dev"))], ["dev", "qa"], (list) => list.map(async (a) => void started.push(a.agent)));
    expect(started).toHaveLength(12);
    expect(notes[0]).toMatch(/não despachei \*\*tester\*\*.*Disponíveis: dev, qa/);
    expect(notes[1]).toContain("▶ despachei **dev** no E-1");
    expect(notes.at(-1)).toMatch(/não despachei \*\*dev\*\*.*limite/);
  });
  it("agente que falha na partida não vira despachado", async () => {
    const [note] = await runDispatches([act("dev")], ["dev"], (list) => list.map(async () => { throw new Error("provider indisponível"); }));
    expect(note).toContain("não começou: provider indisponível");
    expect(note).not.toContain("▶");
  });
  it("o Maestro recebe os nomes que valem", () => {
    expect(agentsContext(["dev", "qa"])).toContain("dev, qa");
    expect(agentsContext([])).toContain("não emita despacho");
  });
});

describe("o Maestro liga agente a card e vê o resultado", () => {
  const issue = (key: string) => ({ key, summary: `resumo ${key}`, status: "A fazer", type: "Task", category: "new" as const });
  const epics = [{ epic: issue("E-1"), childrenTotal: 3, childrenDone: 1, open: [issue("E-11"), issue("E-12")] }];
  const done = { id: "r", agent: "revisor", provider: "fake", mode: "dispatch" as const, epic: "E-1", card: "E-11", task: "revisar", startedAt: "2026-12-30T00:00:00.000Z", durationMs: 88_000, exitCode: 0, output: "APROVADO sem ressalva", status: "done" as const };

  it("o retrato traz os cards abertos e o que o último agente respondeu", () => {
    const ctx = buildMaestroContext({ epics, records: [done] });
    expect(ctx).toContain("E-12 · A fazer · resumo E-12");
    expect(ctx).toContain("APROVADO sem ressalva");
    expect(ctx).toContain("card E-11");
  });
  it("o despacho leva o card, e chave de filha no lugar do épico é corrigida", () => {
    const [action] = parseMaestroActions("ok [[dispatch: agente=dev, epico=E-1, card=E-12, tarefa=fazer, com vírgula]]");
    expect(action).toEqual({ agent: "dev", epic: "E-1", card: "E-12", task: "fazer, com vírgula" });
    expect(resolveTarget({ agent: "dev", epic: "E-11", task: "t" }, epics)).toMatchObject({ epic: "E-1", card: "E-11" });
    expect(resolveTarget({ agent: "dev", card: "E-11", task: "t" }, epics)).toMatchObject({ epic: "E-1", card: "E-11" });
    expect(resolveTarget({ agent: "dev", epic: "X-9", task: "t" }, epics)).toEqual({ agent: "dev", epic: "X-9", task: "t" });
  });
  it("a pasta do card vale mais que a do épico", () => {
    expect(workdirFor({ agent: "dev", epic: "E-1", card: "E-11", task: "t" }, { "E-1": "/a", "E-11": "/b" })).toBe("/b");
    expect(workdirFor({ agent: "dev", epic: "E-1", card: "E-12", task: "t" }, { "E-1": "/a" })).toBe("/a");
    expect(workdirFor({ agent: "dev", task: "t" }, { "E-1": "/a" })).toBeUndefined();
  });
  it("o aviso de término leva o resultado, e resposta longa mantém começo e fim", () => {
    expect(agentDoneMessage(done)).toMatch(/revisor terminou no E-11, em 88s[\s\S]*APROVADO/);
    expect(agentDoneMessage({ ...done, exitCode: 2 })).toContain("falhou (exit 2)");
    const long = excerpt(`VEREDITO ${"x".repeat(5_000)} PRÓXIMO`, 1_000);
    expect(long.startsWith("VEREDITO")).toBe(true);
    expect(long.endsWith("PRÓXIMO")).toBe(true);
    expect(long.length).toBeLessThan(1_100);
  });
});
