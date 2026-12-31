import { describe, expect, it } from "vitest";
import { cardFactsReader, KeyedReader, pullsQuery, toCardPulls, within } from "../src/card-facts.js";

const node = (number: number, partial: Record<string, unknown> = {}) => ({ number, title: "feat: x", state: "OPEN", isDraft: false, baseRefName: "staging", headRefName: "feat/x", updatedAt: "2026-12-31T03:00:00Z", repository: { nameWithOwner: "acme/api" }, commits: { nodes: [] }, ...partial });
const never = () => new Promise<never>(() => {});

describe("de quem é o PR", () => {
  it("vale a chave no título, na branch ou num commit; no texto é só citação", () => {
    const nodes = [node(1, { title: "feat[DEMO-2]: x" }), node(2, { headRefName: "fix/DEMO-2-x" }), node(3, { commits: { nodes: [{ commit: { messageHeadline: "fix(a)[DEMO-2]: y" } }] } }), node(4), node(5, { title: "feat[DEMO-20]: x" }), node(6, { title: "[XDEMO-2]" })];
    const read = toCardPulls("DEMO-2", { issueCount: 6, nodes });
    expect(read.list.map((p) => p.number)).toEqual([1, 2, 3]);
    expect(read).toMatchObject({ cited: 3, partial: false });
    expect(toCardPulls("DEMO-2", { issueCount: 40, nodes }).partial).toBe(true);
  });
  it("a consulta junta os cards e só lê", () => {
    const query = pullsQuery("acme", ["DEMO-1", "DEMO-2"]);
    expect(query).toContain('org:acme is:pr \\"DEMO-2\\"');
    expect(query).not.toContain("mutation");
  });
});

describe("KeyedReader", () => {
  it("lê em lote, guarda, e só relê o que venceu", async () => {
    const asked: string[][] = [];
    const reader = new KeyedReader<number>(async (keys) => { asked.push(keys); return new Map(keys.map((k) => [k, 1])); }, { batch: 2, ttlMs: 1_000 });
    await reader.get(["A", "B", "C"], 100);
    await reader.get(["B", "C"], 100);
    expect(asked).toEqual([["A", "B"], ["C"]]);
    await reader.get(["B"], 100, Date.now() + 2_000);
    expect(asked).toHaveLength(3);
  });
  it("lote que falha não derruba os outros, e o valor antigo continua com a hora dele", async () => {
    let down = false;
    const reader = new KeyedReader<number>(async (keys) => { if (down || keys[0] === "B") throw new Error("fora"); return new Map(keys.map((k) => [k, 1])); }, { batch: 1, ttlMs: 1_000 });
    const first = await reader.get(["A", "B"], 100);
    expect([...first.keys()]).toEqual(["A"]);
    down = true;
    expect((await reader.get(["A"], 100, Date.now() + 5_000)).get("A")).toEqual(first.get("A"));
  });
  it("lentidão não segura: devolve o que tem no prazo e não repete a consulta em curso", async () => {
    let calls = 0;
    const reader = new KeyedReader<number>((keys) => { calls++; return keys[0] === "A" ? Promise.resolve(new Map([["A", 1]])) : never(); }, { batch: 1, ttlMs: 1_000 });
    const started = Date.now();
    expect([...(await reader.get(["A", "B"], 50)).keys()]).toEqual(["A"]);
    await reader.get(["B"], 50);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls).toBe(2);
  });
});

describe("cardFactsReader", () => {
  const reply = async (args: string[]) => JSON.stringify({ data: Object.fromEntries([...args.join(" ").matchAll(/(k\d+):search/g)].map((m) => [m[1], { issueCount: 1, nodes: [node(9, { title: "[DEMO-2]" })] }])) });
  it("junta PR e marcação do Jira", async () => {
    const jqls: string[] = [];
    const read = cardFactsReader({ org: "acme", gh: reply, search: async (jql) => { jqls.push(jql); return [{ key: "DEMO-2" }]; } });
    const facts = await read(["DEMO-1", "DEMO-2", "sem chave\""], []);
    expect(facts.pulls.get("DEMO-2")!.value.list[0].number).toBe(9);
    expect([facts.flagged.get("DEMO-1")!.value, facts.flagged.get("DEMO-2")!.value]).toEqual([false, true]);
    expect(jqls).toEqual(["key in (DEMO-1, DEMO-2) AND Flagged is not EMPTY"]);
  });
  it("GitHub e Jira fora, ou sem organização: nada consultado, e o retrato sai", async () => {
    const down = async () => { throw new Error("fora"); };
    for (const read of [cardFactsReader({ org: "acme", gh: down, search: down }), cardFactsReader({ gh: reply, search: undefined })]) {
      const facts = await read(["DEMO-2"], []);
      expect([facts.pulls.size, facts.flagged.size]).toEqual([0, 0]);
    }
  });
  it("resposta do GitHub com erro parcial conta como falha", async () => {
    const read = cardFactsReader({ org: "acme", gh: async () => JSON.stringify({ data: { k0: null }, errors: [{ message: "x" }] }), search: undefined });
    expect((await read(["DEMO-2"], [])).pulls.size).toBe(0);
  });
});

it("within corta a espera com o motivo e repassa a falha original", async () => {
  await expect(within(never(), 20, "o Jira")).rejects.toThrow("o Jira não respondeu em");
  await expect(within(Promise.reject(new Error("403")), 20, "o Jira")).rejects.toThrow("403");
  await expect(within(Promise.resolve(1), 20, "o Jira")).resolves.toBe(1);
});
