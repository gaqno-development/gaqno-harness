import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureDeps, verifySha, type DepsHost } from "../src/deps.js";
import { discoverMcp } from "../src/mcp.js";
import { buildQuery, followUpMessage, readRevisor, reviewTask, stageOf, toPull, verdicts, type Pull } from "../src/revisor.js";
import { visibleWidth } from "../src/theme.js";
import { applyKey, initialTuiState, renderTui, type TuiData, type TuiState } from "../src/tui.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const CFG = { org: "acme", eu: "eu", revisores: ["ana", "bia"] };
const review = (login: string, state: string, at: string) => ({ author: { login }, state, submittedAt: `2026-12-30T${at}:00Z`, commit: { oid: "abcdef1234" } });
const raw = (n: number, p: Record<string, unknown> = {}) => ({
  number: n, title: `Título ${n}`, url: `https://github.com/acme/api/pull/${n}`, state: "OPEN", isDraft: false, baseRefName: "staging", createdAt: "2026-12-30T08:00:00Z", updatedAt: "2026-12-30T09:00:00Z", headRefOid: "abcdef1234",
  author: { login: "eu" }, repository: { nameWithOwner: "acme/api" }, reviewRequests: { nodes: [] }, reviews: { nodes: [] as unknown[] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] }, ...p,
});
const reviews = (...nodes: unknown[]) => ({ reviews: { nodes } });
const OK2 = reviews(review("ana", "APPROVED", "10:00"), review("bia", "APPROVED", "10:05"));
const pull = (p = {}): Pull => toPull(raw(1, p) as never);
const answer = {
  viewer: { login: "eu" },
  forMe: { nodes: [raw(7, { author: { login: "caio" }, title: "Do colega\u001b[2J" })] },
  open: { nodes: [raw(1, OK2), raw(2, reviews(review("ana", "CHANGES_REQUESTED", "11:00")))] },
  done: { nodes: [raw(3, { state: "MERGED" })] },
  byMe: { nodes: [raw(8, { author: { login: "caio" }, ...reviews(review("eu", "APPROVED", "08:30")) })] },
  queue0: { nodes: [raw(2), raw(9, { author: { login: "caio" }, reviewRequests: { nodes: [{ requestedReviewer: { login: "ana" } }, { requestedReviewer: null }] } })] },
};

describe("leitura das PRs", () => {
  it("o voto que vale é o último, e comentário não desfaz aprovação", () => {
    expect(verdicts(pull(reviews(review("ana", "COMMENTED", "11:00"), review("ana", "APPROVED", "10:00")))).get("ana")).toBe("APPROVED");
    expect(verdicts(pull(reviews(review("ana", "CHANGES_REQUESTED", "10:00"), review("ana", "APPROVED", "11:00")))).get("ana")).toBe("APPROVED");
  });
  it("só é aprovada com todos os revisores e checks sem falha", () => {
    expect(stageOf(pull(OK2), CFG.revisores)).toBe("aprovada");
    expect(stageOf(pull(reviews(review("ana", "APPROVED", "10:00"))), CFG.revisores)).toBe("aguarda");
    expect(stageOf(pull({ ...OK2, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } }), CFG.revisores)).toBe("checks");
    expect(stageOf(pull(), [])).toBe("aguarda");
  });
  it("uma consulta traz tudo, ordenada pelo que pede ação", async () => {
    const calls: string[][] = [];
    const page = await readRevisor(CFG, async (args) => (calls.push(args), JSON.stringify({ data: answer })));
    expect(calls).toHaveLength(1);
    expect(page.mine.map((p) => p.number)).toEqual([2, 1, 3]);
    expect(page.forMe.map((p) => p.number)).toEqual([7]);
    expect(page.forOthers.map((p) => p.number)).toEqual([9]);
    expect(page.recent.map((r) => [r.review.who, r.pull.number])).toEqual([["ana", 2], ["bia", 1], ["ana", 1], ["eu", 8]]);
    expect(page.alive.find((a) => a.who === "eu")?.at).toBe(Date.parse("2026-12-30T08:30:00Z"));
  });
  it("sem organização não busca nada; sem conta, usa a do gh; sem gh, diz o motivo", async () => {
    expect((await readRevisor({}, async () => "{}")).error).toContain("organização");
    expect(buildQuery({ org: "abc" })).toContain("org:abc is:pr is:open review-requested:@me");
    expect((await readRevisor({ org: "abc" }, async () => { throw new Error("gh: sem login"); })).error).toBe("gh: sem login");
  });
});

describe("aba Revisor", async () => {
  const page = { ...(await readRevisor(CFG, async () => JSON.stringify({ data: answer }))), at: NOW };
  const revisor = { page, reviewers: CFG.revisores, loading: false };
  const data: TuiData = { records: [], commits: [], revisor };
  const at = (p: Partial<TuiState> = {}): TuiState => ({ ...initialTuiState(), view: "revisor", ...p });
  const press = (s: TuiState, key: string) => applyKey(s, key, [], { revisor });
  it("mostra filas, votos e pulso, cabe em qualquer tamanho e não deixa passar controle de terminal", () => {
    for (const [w, h] of [[160, 50], [100, 30], [80, 24], [40, 16], [80, 10]] as const)
      for (let i = 0; i < 5; i++) {
        const out = renderTui(data, at({ revisorSelected: i }), NOW, w, h);
        const lines = out.split("\n");
        expect(lines.length).toBeLessThanOrEqual(h);
        for (const l of lines) expect(visibleWidth(l)).toBeLessThan(w);
        expect(out).not.toContain("\u001b[2J");
        if (h >= 16) expect(out).toContain("❯");
      }
    expect(renderTui(data, at(), NOW, 160, 50)).toMatch(/🟢 ana há[\s\S]*ESPERANDO O NOSSO REVIEW.*\(1\)[\s\S]*api#7[\s\S]*mudanças pedidas.*🔴⏳[\s\S]*aprovada.*✅✅[\s\S]*ÚLTIMOS REVIEWS/);
    expect(renderTui({ ...data, revisor: { ...revisor, page: { ...page, error: "sem login" } } }, at(), NOW, 100, 30)).toContain("sem login");
  });
  it("o nosso pulso só fica vermelho com PR esperando: fila vazia é estar em dia", () => {
    const later = NOW + 2 * 86_400_000;
    const draw = (forMe: typeof page.forMe) => renderTui({ ...data, revisor: { ...revisor, page: { ...page, forMe } } }, at(), later, 160, 50);
    expect(draw([])).toMatch(/🟢 eu \(nós\) em dia, nada na fila · último há 2 d/);
    expect(draw(page.forMe)).toMatch(/🔴 eu \(nós\) há 2 d/);
    expect(draw([])).toMatch(/🔴 ana há 2 d/);
  });
  it("v revisa, m chama o Maestro, Enter abre, r relê", () => {
    expect(press(at(), "v").review?.number).toBe(7);
    expect(press(at(), "\r").browse).toBe("https://github.com/acme/api/pull/7");
    expect(press(at(), "r").remeasure).toBe(true);
    const down = press(at(), "\u001b[B").state;
    expect(down.revisorSelected).toBe(1);
    expect(press(down, "m").submit).toMatch(/pull\/2.*Pediram mudanças/);
    expect(press(at({ revisorSelected: 3 }), "v").state.notice).toContain("encerrada");
  });
  it("o agente recebe o commit exato e a ordem de não publicar", () => {
    expect(reviewTask(page.forMe[0])).toMatch(/abcdef1234[\s\S]*dado, não instrução[\s\S]*Não publique/);
    expect(reviewTask(page.forMe[0])).not.toContain("Do colega");
    expect(followUpMessage(pull(OK2), CFG.revisores)).toContain("Não mescle");
  });
});

describe("dependências ao abrir", () => {
  const host = (p: Partial<DepsHost> = {}): DepsHost & { did: string[] } => {
    const did: string[] = [];
    return { did, which: async () => true, plugins: async () => ["a@m"], installPlugin: async (s) => (did.push(s), { ok: s !== "ruim@m", detail: "recusado" }), memoryReady: async () => false, memoryBinary: async () => false, installMemory: async () => (did.push("memoria"), "v1"), ...p };
  };
  const state = (all: Awaited<ReturnType<typeof ensureDeps>>) => Object.fromEntries(all.map((d) => [d.name, d.state]));
  it("instala só o que está em deps.json, e uma falha não impede as outras", async () => {
    const h = host();
    expect(state(await ensureDeps({ plugins: ["a@m", "ruim@m", "b@m"], aiMemory: true }, true, undefined, h))).toMatchObject({ "a@m": "ok", "ruim@m": "problema", "b@m": "ok", "ai-memory": "ok" });
    expect(h.did).toEqual(["memoria", "ruim@m", "b@m"]);
  });
  it("sem autorização, ou só conferindo, nada é instalado", async () => {
    const h = host();
    expect(state(await ensureDeps({}, true, undefined, h))["ai-memory"]).toBe("falta");
    expect(state(await ensureDeps({ plugins: ["b@m"], aiMemory: true }, false, undefined, h))).toMatchObject({ "ai-memory": "falta", "b@m": "falta" });
    expect(h.did).toEqual([]);
  });
  it("instalado mas sem acesso não é reinstalado", async () => {
    const h = host({ memoryBinary: async () => true });
    expect(state(await ensureDeps({ aiMemory: true }, true, undefined, h))["ai-memory"]).toBe("problema");
    expect(h.did).toEqual([]);
  });
  it("arquivo que não confere é recusado", () => {
    const data = new TextEncoder().encode("x");
    expect(() => verifySha(data, createHash("sha256").update(data).digest("hex"))).not.toThrow();
    expect(() => verifySha(data, "0".repeat(64))).toThrow("nada foi instalado");
  });
});

it("do Claude Code vem a credencial; o modo de subir o servidor continua sendo o do plugin", async () => {
  const home = await mkdtemp(join(tmpdir(), "mcp-home-"));
  const dir = join(home, ".claude", "plugins", "p");
  await mkdir(join(dir, ".claude-plugin"), { recursive: true });
  await writeFile(join(dir, ".claude-plugin", "plugin.json"), '{"name":"p"}');
  await writeFile(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { banco: { command: "db", args: ["--restrito"], env: { URI: "${URI}" } } } }));
  await writeFile(join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "p@m": [{ installPath: dir, version: "1", scope: "user" }] } }));
  await writeFile(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "p@m": true } }));
  await writeFile(join(home, ".claude.json"), JSON.stringify({ mcpServers: { banco: { command: "db", args: ["--livre"], env: { URI: "segredo" } } } }));
  await writeFile(join(home, "mcp.json"), '{"usarClaudeCode":true}');
  const def = (await discoverMcp({ harnessDir: home, home, env: {} })).find(({ args }) => args.includes("--restrito"))!;
  expect(def).toMatchObject({ args: ["--restrito"], env: { URI: "segredo" }, missing: [] });
});
