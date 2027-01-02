import { describe, expect, it } from "vitest";
import { cardOf, deliveriesReader, epicsOf, pullsQuery, shortTitle, integrationBranch, timelineLines, type Deliveries, type Delivery } from "../src/deliveries.js";
import { JiraRestTracker } from "../src/jira.js";
import { visibleWidth } from "../src/theme.js";
import { initialTuiState, renderTui, type TuiData } from "../src/tui.js";

const NOW = Date.parse("2026-12-31T19:00:00Z");
const pr = (number: number, at: string, partial: Partial<Delivery> = {}): Delivery => ({ repo: "acme-panel", number, title: "abrir o ranking", base: "staging", at: Date.parse(at), card: "DEMO-2", epic: { key: "DEMO-1", name: "Agentes" }, ...partial });
const read = (list: Delivery[], partial = false): Deliveries => ({ list, partial, epicsUnread: false });

describe("de qual card é a PR", () => {
  it("o título vale antes da branch, e só projeto acompanhado conta", () => {
    expect(cardOf("feat(a)[DEMO-2]: x", "feat/DEMO-9-x", ["DEMO"])).toBe("DEMO-2");
    expect(cardOf("feat: x", "feat/DEMO-9-x", ["DEMO"])).toBe("DEMO-9");
    expect(cardOf("fix: ler UTF-8 e SHA-256", "fix/texto", ["DEMO"])).toBeUndefined();
    expect(cardOf("feat[ABC-1]: x", "x", [])).toBe("ABC-1");
  });
  it("o título perde o prefixo do commit e a chave, que já estão no bloco", () => {
    expect(shortTitle("feat(campanhas)[DEMO-2]: abrir Resgates")).toBe("abrir Resgates");
    expect(shortTitle("feat(DEMO-2): abrir Resgates")).toBe("abrir Resgates");
    expect(shortTitle("DEMO-2 · Gerar capa")).toBe("Gerar capa");
    expect(shortTitle("Ajuste: manter o texto")).toBe("Ajuste: manter o texto");
  });
});

describe("leitura", () => {
  const node = (number: number, title: string, mergedAt: string | null) => ({ number, title, baseRefName: "main", headRefName: "x", createdAt: "2026-12-29T10:00:00Z", mergedAt, repository: { nameWithOwner: "acme/api" } });
  const answer = (nodes: unknown[], issueCount = nodes.length, open: unknown[] = []) => async () => JSON.stringify({ data: { merged: { issueCount, nodes }, open: { issueCount: open.length, nodes: open } } });

  it("ordena pelo merge, liga ao épico e avisa quando há mais do que leu", async () => {
    const got = await deliveriesReader({ org: "acme", projects: ["DEMO"], gh: answer([node(1, "[DEMO-2]: a", "2026-12-30T10:00:00Z"), node(2, "[DEMO-3]: b", "2026-12-31T10:00:00Z")], 9), epics: async (keys) => new Map(keys.map((k) => [k, k === "DEMO-2" ? { key: "DEMO-1", name: "Agentes" } : null])) })(NOW);
    expect(got.list.map((d) => [d.number, d.repo, d.epic?.key])).toEqual([[2, "api", undefined], [1, "api", "DEMO-1"]]);
    expect(got).toMatchObject({ partial: true, epicsUnread: false });
  });
  it("a aberta entra pelo dia em que abriu; mesclada no meio da leitura não aparece duas vezes", async () => {
    const merged = node(1, "[DEMO-2]: a", "2026-12-30T10:00:00Z");
    const got = await deliveriesReader({ org: "acme", projects: ["DEMO"], gh: answer([merged], 1, [{ ...merged, mergedAt: null }, node(2, "[DEMO-3]: b", null)]), epics: async () => new Map() })(NOW);
    expect(got.list.map((d) => [d.number, d.open, d.at])).toEqual([[1, false, Date.parse("2026-12-30T10:00:00Z")], [2, true, Date.parse("2026-12-29T10:00:00Z")]]);
    expect(got.partial).toBe(false);
  });
  it("diz o que cada revisor respondeu: pedido em aberto vale mais que voto, e voto de commit anterior é antigo", async () => {
    const vote = (login: string, state: string, oid = "novo", __typename = "User") => ({ author: { __typename, login }, state, commit: { oid } });
    const open = { ...node(1, "x", null), isDraft: true, headRefOid: "novo", reviewRequests: { nodes: [{ requestedReviewer: { login: "bia" } }] }, votes: { nodes: [vote("ana", "APPROVED", "velho"), vote("bia", "CHANGES_REQUESTED"), vote("caio", "CHANGES_REQUESTED")] }, latest: { nodes: [vote("ana", "COMMENTED"), vote("duda", "COMMENTED"), vote("robo", "COMMENTED", "novo", "Bot"), vote("eu", "COMMENTED")] } };
    const got = await deliveriesReader({ org: "acme", me: "eu", projects: [], gh: answer([], 0, [open]), epics: async () => new Map() })(NOW);
    expect(got.list[0]).toMatchObject({ draft: true, reviewers: [{ who: "ana", state: "APPROVED", old: true }, { who: "bia" }, { who: "caio", state: "CHANGES_REQUESTED", old: false }, { who: "duda", state: "COMMENTED" }] });
    expect(got.list[0].reviewers![1].state).toBeUndefined();
  });
  it("Jira fora do ar não esconde as PRs", async () => {
    const got = await deliveriesReader({ org: "acme", projects: ["DEMO"], gh: answer([node(1, "[DEMO-2]: a", "2026-12-30T10:00:00Z")]), epics: async () => { throw new Error("fora"); } })(NOW);
    expect(got).toMatchObject({ epicsUnread: true, list: [{ number: 1, card: "DEMO-2" }] });
  });
  it("a consulta só lê e fica na organização, na conta e no período", () => {
    const query = pullsQuery("acme", "eu", NOW);
    expect(query).toContain("org:acme is:pr author:eu is:merged merged:>=2026-12-24");
    expect(query).toContain("org:acme is:pr author:eu is:open created:>=2026-12-24");
    expect(query).not.toContain("mutation");
    expect(pullsQuery("acme", "eu", NOW, ["outra/ferramenta", "x is:public"])).toContain("org:acme repo:outra/ferramenta is:pr author:eu");
  });
});

describe("épico do card", () => {
  const issue = (key: string, level: number, parent?: string) => ({ key, fields: { summary: `nome ${key}`, issuetype: { hierarchyLevel: level }, ...(parent ? { parent: { key: parent } } : {}) } });
  const jira = (known: ReturnType<typeof issue>[]) => new JiraRestTracker({ baseUrl: "https://x", email: "e", token: "t" }, (async (url: string) => {
    const keys = /key in \(([^)]*)\)/.exec(decodeURIComponent(url))![1].split(", ");
    const found = known.filter((i) => keys.includes(i.key));
    return found.length === keys.length ? new Response(JSON.stringify({ issues: found })) : new Response("não existe", { status: 400 });
  }) as typeof fetch);

  it("sobe da subtarefa ao épico; o próprio épico vale por si; card solto vale por si", async () => {
    const got = await epicsOf(jira([issue("D-1", 1), issue("D-2", 0, "D-1"), issue("D-3", -1, "D-2"), issue("D-4", 0)]), ["D-1", "D-3", "D-4"]);
    expect(got.get("D-1")?.key).toBe("D-1");
    expect(got.get("D-3")).toEqual({ key: "D-1", name: "nome D-1" });
    expect(got.get("D-4")).toEqual({ key: "D-4", name: "nome D-4" });
  });
  it("chave que não existe não derruba as outras", async () => {
    const got = await epicsOf(jira([issue("D-1", 1), issue("D-2", 0, "D-1")]), ["D-2", "D-99"]);
    expect(got.get("D-2")?.key).toBe("D-1");
    expect(got.get("D-99")).toBeNull();
  });
  it("Jira fora do ar é erro, e não card sem épico", async () => {
    const down = new JiraRestTracker({ baseUrl: "https://x", email: "e", token: "t" }, (async () => new Response("fora", { status: 503 })) as unknown as typeof fetch);
    await expect(epicsOf(down, ["D-2"])).rejects.toThrow("503");
  });
});

describe("linha do tempo", () => {
  const list = [
    pr(9, "2026-12-31T18:00:00Z", { base: "main" }),
    pr(8, "2026-12-31T17:00:00Z", { epic: null, card: "DEMO-7", repo: "acme-api" }),
    pr(7, "2026-12-31T16:00:00Z"),
    pr(6, "2026-12-31T02:30:00Z"),
  ];
  it("um degrau por dia no fuso de Brasília, PRs juntas por épico e destino no marcador", () => {
    expect(timelineLines(read(list), NOW, 38, 20)).toEqual([
      `PRS · 7D${" ".repeat(5)}◇ aberta ○ staging ● main`,
      `hoje  ┬${"─".repeat(25)} 3 PRs`,
      "15:00 ├ DEMO-1 Agentes",
      "      │ ● panel #9  ○ panel #7",
      "14:00 ├ DEMO-7",
      "      │ ○ api #8 abrir o ranking",
      "",
      `ontem ┬${"─".repeat(26)} 1 PR`,
      "23:30 ├ DEMO-1 Agentes",
      "      │ ○ panel #6 abrir o ranking",
    ]);
  });
  it("com altura de sobra, as frentes do mesmo dia ganham respiro", () => {
    const lines = timelineLines(read(list), NOW, 56, 30);
    expect(lines[0]).toContain("PRS · 7 DIAS");
    expect(lines.slice(1, 7).map((l) => l.trim().slice(0, 9))).toEqual(["", "hoje  ┬──", "15:00 ├ D", "│ ● panel", "│", "14:00 ├ D"]);
    expect(lines.filter((l) => l === "")).toHaveLength(2);
  });
  it("a aberta vem primeiro, com marcador próprio e a base quando não é a mais usada", () => {
    const mixed = [pr(3, "2026-12-31T18:00:00Z"), pr(2, "2026-12-31T17:00:00Z", { open: true, base: "main" }), pr(1, "2026-12-31T16:00:00Z", { open: true })];
    expect(timelineLines(read(mixed), NOW, 56, 9)[3]).toBe("      │ ◇ acme-panel→main #2  ◇ acme-panel #1 +1");
  });
  it("a aberta mostra os revisores quando há altura, e todos cabem na coluna estreita", () => {
    const reviewers = [{ who: "revisora-ana", state: "APPROVED" as const }, { who: "revisor-de-nome-longo" }];
    const list = [pr(2, "2026-12-31T18:00:00Z", { open: true, draft: true, reviewers }), pr(1, "2026-12-31T16:00:00Z")];
    expect(timelineLines(read(list), NOW, 56, 20).slice(3)).toEqual(["      │ ◇ acme-panel #2 rascunho · abrir o ranking", expect.stringMatching(/│   ✅ revisora-ana  ⏳ revisor-de-nome/), "      │ ○ acme-panel #1 abrir o ranking"]);
    const narrow = timelineLines(read(list), NOW, 38, 20);
    expect(narrow[4]).toMatch(/✅ .+⏳ /);
    for (const line of narrow) expect(visibleWidth(line)).toBeLessThanOrEqual(38);
    expect(timelineLines(read([pr(1, "2026-12-31T16:00:00Z", { open: true })]), NOW, 56, 20)[4]).toContain("sem revisor chamado");
  });
  it("repositório de fora não impede o nome curto dos outros, e PR sem card fica com o repositório", () => {
    const list = [pr(3, "2026-12-31T18:00:00Z", { repo: "ferramenta-x", card: undefined, epic: undefined }), pr(2, "2026-12-31T17:00:00Z"), pr(1, "2026-12-31T16:00:00Z", { repo: "acme-api" })];
    const out = timelineLines(read(list), NOW, 56, 20).join("\n");
    expect(out).toContain("ferramenta-x sem card");
    expect(out).toContain("○ panel #2  ○ api #1");
  });
  it("card que o Jira não devolveu se explica pelo título da última PR", () => {
    const lost = [2, 1].map((n) => pr(n, "2026-12-31T18:00:00Z", { epic: null, card: "DEMO-7" }));
    expect(timelineLines(read(lost), NOW, 38, 9)[2]).toBe("15:00 ├ DEMO-7 abrir o ranking");
  });
  it("sem espaço, corta grupos inteiros e diz quantas PRs ficaram de fora", () => {
    const hidden = new Map([[5, 2], [6, 2], [7, 1], [8, 1], [9, 1]]);
    for (let height = 5; height < 11; height++) {
      const lines = timelineLines(read(list), NOW, 38, height);
      const rest = hidden.get(height);
      expect(lines.length).toBeLessThanOrEqual(height);
      if (rest) expect(lines.at(-1)).toBe(rest === 1 ? "+1 PR que não coube" : `+${rest} PRs que não couberam`);
      expect(lines.at(rest ? -2 : -1)).toMatch(/^ {6}│ [○●] /);
    }
    expect(timelineLines(read(list), NOW, 38, 4)).toEqual([]);
  });
  it("muitas PRs do épico no dia: mostra as que cabem e soma o resto", () => {
    const many = Array.from({ length: 12 }, (_, i) => pr(1200 - i, "2026-12-31T18:00:00Z"));
    const line = timelineLines(read(many), NOW, 38, 9)[3];
    const shown = line.match(/#\d+/g)!.length;
    expect(shown).toBeGreaterThan(1);
    expect(line.endsWith(` +${12 - shown}`)).toBe(true);
    expect(visibleWidth(line)).toBeLessThanOrEqual(38);
  });
  it("PR de nome longo que não cabe não impede a seguinte", () => {
    const mixed = [pr(3, "2026-12-31T18:00:00Z"), pr(2, "2026-12-31T17:00:00Z", { repo: "acme-repositorio-de-nome-longo" }), pr(1, "2026-12-31T16:00:00Z")];
    expect(timelineLines(read(mixed), NOW, 38, 9)[3]).toBe("      │ ○ panel #3 #1 +1");
  });
  it("leitura parcial não finge total", () => {
    expect(timelineLines(read(list, true), NOW, 38, 5).at(-1)).toMatch(/^\+\d+ ou mais/);
    expect(timelineLines(read(list, true), NOW, 38, 20).find((l) => l.startsWith("ontem"))).toMatch(/1\+ PRs$/);
  });
  it("base diferente da mais usada aparece escrita, e épico não lido não vira 'sem épico'", () => {
    expect(timelineLines(read([pr(1, "2026-12-31T18:00:00Z", { base: "epic/x" }), pr(2, "2026-12-31T17:00:00Z"), pr(3, "2026-12-31T16:00:00Z")]), NOW, 60, 9).join("\n")).toContain("→epic/x");
    expect(timelineLines({ ...read([pr(1, "2026-12-31T18:00:00Z", { epic: undefined })]), epicsUnread: true }, NOW, 60, 9).join("\n")).toContain("DEMO-2 épico não lido");
  });
  it("nenhuma PR e erro de leitura são coisas diferentes", () => {
    expect(timelineLines(read([]), NOW, 38, 9).join("\n")).toContain("nenhuma em 7 dias");
    expect(timelineLines(undefined, NOW, 38, 9, "gh fora").join("\n")).toContain("não li o GitHub: gh fora");
    expect(timelineLines(undefined, NOW, 38, 9)).toEqual([]);
  });
  it("nada passa da largura, nem com texto largo ou de controle", () => {
    const odd = pr(1, "2026-12-31T18:00:00Z", { title: "\x1b[31m日本語日本語日本語日本語日本語", repo: "um-repositorio-de-nome-enorme-mesmo" });
    for (const line of timelineLines(read([odd]), NOW, 38, 9)) { expect(visibleWidth(line)).toBeLessThanOrEqual(38); expect(line).not.toContain("\x1b[31m"); }
  });
});

describe("no board", () => {
  const list = Array.from({ length: 40 }, (_, i) => pr(100 - i, new Date(NOW - i * 3_600_000).toISOString()));
  const data = (extra: Partial<TuiData> = {}): TuiData => ({ records: [{ id: "x", agent: "dev", provider: "fake", mode: "dispatch", task: "t", epic: "EP-1", startedAt: new Date(NOW - 60_000).toISOString(), durationMs: 1, exitCode: 0, output: "", costUsd: 1 }], commits: ["abc123 um commit"], deliveries: { value: read(list) }, ...extra });

  it("fica abaixo do limite de uso e acima dos commits", () => {
    const out = renderTui(data(), initialTuiState(), NOW, 160, 45);
    expect(out.indexOf("PROVIDERS")).toBeGreaterThan(-1);
    expect(out.indexOf("PRS · 7")).toBeGreaterThan(out.indexOf("PROVIDERS"));
    expect(out.indexOf("COMMITS RECENTES")).toBeGreaterThan(out.indexOf("PRS · 7"));
  });
  it.each([[80, 24], [100, 60], [119, 30], [120, 24], [160, 45], [40, 12]])("%ix%i: a tela continua cabendo", (width, height) => {
    const lines = renderTui(data(), initialTuiState(), NOW, width, height).split("\n");
    expect(lines.length).toBeLessThanOrEqual(height);
    expect(lines.at(-1)).toContain("q: sair");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThan(width);
  });
  it("na tela larga a coluna cresce e a linha do tempo usa a altura toda", () => {
    const lines = renderTui(data(), initialTuiState(), NOW, 237, 70).split("\n");
    const title = lines.find((l) => l.includes("PRS · 7"))!;
    expect(visibleWidth(title) - title.indexOf("PRS · 7")).toBe(56);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThan(237);
  });
  it("sem leitura, a tela é a de antes", () => {
    expect(renderTui(data({ deliveries: undefined }), initialTuiState(), NOW, 160, 45)).not.toContain("PRS · 7");
  });
});

describe("o fluxo de branches vem das PRs, não do código", () => {
  it("a base mais usada fora da principal dá nome à legenda", () => {
    const list = [pr(1, "2026-12-31T18:00:00Z", { base: "develop" }), pr(2, "2026-12-31T17:00:00Z", { base: "develop" }), pr(3, "2026-12-31T16:00:00Z", { base: "epic/x" })];
    expect(integrationBranch(list)).toBe("develop");
    const text = timelineLines(read(list), NOW, 80, 20).join("\n");
    expect(text).toContain("○ develop");
    expect(text).not.toContain("→develop");
    expect(text).toContain("→epic/x");
  });

  it("quem só usa a principal não vê outra na legenda", () => {
    const list = [pr(1, "2026-12-31T18:00:00Z", { base: "master" })];
    expect(integrationBranch(list)).toBeUndefined();
    expect(timelineLines(read(list), NOW, 80, 20)[0]).toMatch(/aberta ● master$/);
  });
});
