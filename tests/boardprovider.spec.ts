import { describe, expect, it } from "vitest";
import { parseBoardChoice, statusFromJiraCategory, statusFromName } from "../src/boardprovider.js";
import { GitHubBoardProvider, validateGitHub } from "../src/github.js";

describe("mapeamento pro status canônico", () => {
  it("Jira: category + nome viram o status do blueprint", () => {
    expect(statusFromJiraCategory("new", "To Do")).toBe("todo");
    expect(statusFromJiraCategory("indeterminate", "In Progress")).toBe("doing");
    expect(statusFromJiraCategory("done", "Done")).toBe("done");
    expect(statusFromJiraCategory("indeterminate", "Code Review")).toBe("review");
    expect(statusFromJiraCategory("new", "Backlog")).toBe("backlog");
  });
  it("nomes livres (GitHub Projects) viram o status canônico", () => {
    expect(statusFromName("In Progress")).toBe("doing");
    expect(statusFromName("Em andamento")).toBe("doing");
    expect(statusFromName("Done")).toBe("done");
    expect(statusFromName("Concluído")).toBe("done");
    expect(statusFromName("In Review")).toBe("review");
    expect(statusFromName("Todo")).toBe("todo");
  });
  it("a escolha do wizard aceita número, nome ou Enter (manter)", () => {
    expect(parseBoardChoice("1")).toBe("jira");
    expect(parseBoardChoice("GitHub Projects")).toBe("github");
    expect(parseBoardChoice("3")).toBe("linear");
    expect(parseBoardChoice("", "github")).toBe("github");
    expect(parseBoardChoice("")).toBeNull();
  });
});

const ghFetch =
  (mode: "ok" | "no-project") =>
  async (_url: unknown, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? "{}") as { query: string };
    const json = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data }), text: async () => "" });
    if (body.query.includes("viewer")) return json({ viewer: { login: "gaqno" } });
    if (body.query.includes("projectsV2(first")) {
      return json({ organization: { projectsV2: { nodes: [{ id: "PVT_1", number: 6, title: "Gaqno — Entregas" }] } } });
    }
    if (body.query.includes("projectV2(number")) {
      if (mode === "no-project") throw new Error("não deveria chegar aqui");
      return json({
        organization: {
          projectV2: {
            id: "PVT_1",
            title: "Gaqno — Entregas",
            fields: {
              nodes: [
                {
                  id: "F1",
                  name: "Status",
                  options: [
                    { id: "O1", name: "Todo" },
                    { id: "O2", name: "In Progress" },
                    { id: "O3", name: "Done" },
                  ],
                },
              ],
            },
            items: {
              nodes: [
                {
                  id: "I1",
                  content: { title: "Mover o card", number: 12, url: "https://github.com/x/12", state: "OPEN" },
                  fieldValues: { nodes: [{ name: "In Progress", field: { id: "F1", name: "Status" } }] },
                },
                {
                  id: "I2",
                  content: { title: "Fechado", number: 13, url: "https://github.com/x/13", state: "CLOSED" },
                  fieldValues: { nodes: [{ name: "Done", field: { id: "F1", name: "Status" } }] },
                },
                { id: "I3", content: null, fieldValues: { nodes: [] } },
              ],
            },
          },
        },
      });
    }
    if (body.query.includes("updateProjectV2ItemFieldValue")) return json({ updateProjectV2ItemFieldValue: { projectV2Item: { id: "I1" } } });
    throw new Error(`query inesperada: ${body.query.slice(0, 60)}`);
  };

describe("GitHubBoardProvider", () => {
  const cfg = { token: "ghp_teste", owner: "gaqno-development", ownerType: "org" as const, projectNumber: 6 };

  it("lista boards e itens no modelo canônico (com o Status do projeto)", async () => {
    const provider = new GitHubBoardProvider(cfg, ghFetch("ok") as typeof fetch);
    expect((await provider.listBoards())[0].title).toBe("Gaqno — Entregas");
    const items = await provider.listItems();
    expect(items).toHaveLength(2); // o item sem conteúdo (draft) é ignorado
    expect(items[0]).toMatchObject({ key: "#12", status: "doing", provider: "github" });
    expect(items[1].status).toBe("done");
    expect((await provider.getItem("#13"))?.title).toBe("Fechado");
  });

  it("moveItem resolve a opção do Status pelo nome canônico", async () => {
    const provider = new GitHubBoardProvider(cfg, ghFetch("ok") as typeof fetch);
    await expect(provider.moveItem("I1", "done")).resolves.toBeUndefined();
  });

  it("validateGitHub confirma token + projeto; número errado falha com a lista do que existe", async () => {
    expect((await validateGitHub(cfg, ghFetch("ok") as typeof fetch)).ok).toBe(true);
    const wrong = await validateGitHub({ ...cfg, projectNumber: 99 }, ghFetch("ok") as typeof fetch);
    expect(wrong.ok).toBe(false);
    expect(wrong.detail).toContain("#6");
  });
});
