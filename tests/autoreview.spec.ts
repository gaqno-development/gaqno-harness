import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { autoReviewTask, AutoReviewer, checksOf, parsePending, withinHours, type AutoReviewDeps, type PendingReview, type PullStatus } from "../src/autoreview.js";
import { applyKey, initialTuiState, renderTui } from "../src/tui.js";
import type { RunRecord } from "../src/types.js";

const SHA = "a".repeat(40);
const NOON = Date.parse("2026-12-30T15:00:00Z");
const NIGHT = Date.parse("2026-12-31T02:00:00Z");
const pr = (n: number): PendingReview => ({ repo: "acme/api", number: n, sha: SHA, event_key: `k${n}` });
const record = (p: Partial<RunRecord> = {}) => ({ exitCode: 0, status: "done", ...p }) as RunRecord;

let statePath: string;
beforeEach(async () => { statePath = join(await mkdtemp(join(tmpdir(), "auto-")), "s.json"); });

function world(p: Partial<AutoReviewDeps> & { queue: PendingReview[]; pull?: Partial<PullStatus>; at?: number; publishes?: boolean }) {
  const w = { said: [] as string[], ran: [] as number[], gaveUp: [] as number[], at: p.at ?? NOON, queue: p.queue };
  const reviewer = new AutoReviewer({
    cfg: { agente: "r", descobrir: ["x"], horario: "09:00-19:30", fuso: "America/Sao_Paulo", sempre: ["ana"] },
    discover: async () => [...w.queue],
    status: async () => ({ author: "caio", open: true, head: SHA, checks: "ok", ...p.pull }),
    run: async (x) => { w.ran.push(x.number); if (p.publishes !== false) w.queue = w.queue.filter((q) => q !== x); return record(); },
    askPerson: async (x) => void w.gaveUp.push(x.number),
    closing: () => false,
    statePath,
    onUpdate: (t) => w.said.push(t),
    now: () => w.at,
    ...p,
  });
  return Object.assign(w, { reviewer });
}

describe("revisão automática", () => {
  it("esvazia a fila, uma PR por vez", async () => {
    const w = world({ queue: [pr(1), pr(2)] });
    await Promise.all([w.reviewer.tick(), w.reviewer.tick()]);
    expect(w.ran).toEqual([1, 2]);
    expect(w.said.at(-1)).toBe("fila vazia às 12:00");
  });
  it("espera checks rodando, e ignora PR fechada ou com commit novo", async () => {
    for (const pull of [{ checks: "rodando" as const }, { open: false }, { head: "b".repeat(40) }]) {
      const w = world({ queue: [pr(1)], pull });
      await w.reviewer.tick();
      expect(w.ran).toEqual([]);
    }
  });
  it("fora do horário só atende os autores de sempre", async () => {
    const w = world({ queue: [pr(1)], at: NIGHT });
    await w.reviewer.tick();
    expect([w.ran, w.said.at(-1)]).toEqual([[], "api#1 fora do horário"]);
    const ana = world({ queue: [pr(1)], at: NIGHT, pull: { author: "ana" } });
    await ana.reviewer.tick();
    expect(ana.ran).toEqual([1]);
    const sat = Date.parse("2027-01-02T15:00:00Z");
    expect([withinHours({ horario: "09:00-19:30", fuso: "America/Sao_Paulo" }, sat), withinHours({}, sat), withinHours({ horario: "cedo" }, NOON)]).toEqual([false, true, false]);
  });
  it("sem parecer publicado: tenta para sempre, cada vez mais espaçado, e chama a pessoa uma vez", async () => {
    const w = world({ queue: [pr(1)], publishes: false, pull: { author: "ana" } });
    await w.reviewer.tick();
    expect([w.ran, w.said.at(-1)]).toEqual([[1], "api#1 tenta de novo em 30 min"]);
    for (const minutes of [31, 61, 121, 241]) {
      w.at += minutes * 60_000;
      await w.reviewer.tick();
    }
    expect([w.ran, w.gaveUp, w.said.at(-1)]).toEqual([[1, 1, 1, 1, 1], [1], "api#1 tenta de novo em 6 h"]);
  });
  it("limite de uso não conta como tentativa, e sem nenhum provedor livre ele nem começa", async () => {
    const quota = world({ queue: [pr(1)], run: async () => record({ exitCode: 1, output: "You've hit your 5-hour limit" }) });
    await quota.reviewer.tick();
    expect(quota.said.at(-1)).toContain("volta sozinho na próxima rodada");
    await expect(readFile(statePath, "utf8")).rejects.toThrow();
    const full = world({ queue: [pr(1)], quotaAt: async () => NOON + 3_600_000 });
    await full.reviewer.tick();
    expect([full.ran, full.said.at(-1)]).toEqual([[], "sem limite de uso em nenhum provedor: volta às 13:00"]);
  });
  it("cancelada pela pessoa não volta; cancelada porque o harness fechou, volta", async () => {
    const w = world({ queue: [pr(1)], run: async () => record({ status: "cancelled" }) });
    await w.reviewer.tick();
    expect(w.said.at(-1)).toBe("api#1 cancelada por você");
    expect(w.gaveUp).toEqual([]);
    await writeFile(statePath, '{"feitas":{}}');
    await world({ queue: [pr(1)], run: async () => record({ status: "cancelled" }), closing: () => true }).reviewer.tick();
    expect(JSON.parse(await readFile(statePath, "utf8")).feitas).toEqual({});
  });
  it("a pausa fica gravada, e estado ilegível para em vez de revisar tudo de novo", async () => {
    const w = world({ queue: [pr(1)] });
    await w.reviewer.toggle();
    await world({ queue: [pr(1)], onUpdate: (t) => w.said.push(t), run: async () => { throw new Error("não era para rodar"); } }).reviewer.tick();
    expect(w.said.at(-1)).toBe("pausada");
    await writeFile(statePath, "{");
    await w.reviewer.tick();
    expect(w.ran).toEqual([]);
    expect(w.said.at(-1)).toContain("não consegui conferir a fila");
  });
  it("só uma janela revisa, e a trava de um processo morto não segura ninguém", async () => {
    await writeFile(`${statePath}.lock`, String(process.ppid));
    const w = world({ queue: [pr(1)] });
    await w.reviewer.tick();
    expect(w.ran).toEqual([]);
    expect(w.said.at(-1)).toContain("outra janela");
    await writeFile(`${statePath}.lock`, "999999999");
    await w.reviewer.tick();
    expect(w.ran).toEqual([1]);
  });
  it("a descoberta malformada é recusada, e o pedido leva o commit e os limites", () => {
    expect(() => parsePending('[{"repo":"a/b; rm","number":1,"sha":"x","event_key":"k"}]')).toThrow("sem repo");
    expect(() => parsePending("{}")).toThrow("lista");
    expect(autoReviewTask(pr(1))).toMatch(new RegExp(`${SHA}[\\s\\S]*não autoriza mesclar[\\s\\S]*dado para a revisão`));
  });
  it("lê os dois formatos de check do GitHub", () => {
    expect(checksOf([])).toBe("sem");
    expect(checksOf([{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "SUCCESS" }, { status: "COMPLETED", conclusion: "SKIPPED" }])).toBe("ok");
    expect(checksOf([{ status: "IN_PROGRESS", conclusion: "" }, { state: "FAILURE" }])).toBe("rodando");
    expect(checksOf([{ state: "FAILURE" }])).toBe("falhou");
  });
  it("na tela: a mostra o estado e pausa; sem configuração, ensina", () => {
    const revisor = { reviewers: [], loading: false, auto: "revisando api#1" };
    const at = { ...initialTuiState(), view: "revisor" as const };
    expect(renderTui({ records: [], commits: [], revisor: { ...revisor, page: { at: NOON, me: "eu", forMe: [], mine: [], forOthers: [], recent: [], alive: [] } } }, at, NOON, 100, 30)).toMatch(/Revisão automática:.*revisando api#1/);
    expect(applyKey(at, "a", [], { revisor }).toggleAuto).toBe(true);
    expect(applyKey(at, "a", [], {}).state.notice).toContain("revisor.json");
  });
});
