import { afterEach, describe, expect, it, vi } from "vitest";
import { validateOllama } from "../src/connect.js";
import { ollamaProvider } from "../src/providers.js";

describe("ollama", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("validateOllama lista os modelos do /api/tags", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ models: [{ name: "llama3.1" }, { name: "qwen2.5-coder" }] }),
    })) as unknown as typeof fetch;
    const v = await validateOllama("http://localhost:11434", fetchFn);
    expect(v.ok).toBe(true);
    expect(v.models).toEqual(["llama3.1", "qwen2.5-coder"]);
  });

  it("validateOllama fora do ar vira detalhe com o caminho de instalação", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const v = await validateOllama("http://localhost:11434", fetchFn);
    expect(v.ok).toBe(false);
    expect(v.detail).toContain("ollama serve");
  });

  it("o provider roda no /api/chat e devolve o conteúdo (custo zero)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ message: { content: "resposta local" } }),
        text: async () => "",
      })),
    );
    const result = await ollamaProvider.run({ prompt: "oi", model: "llama3.1", cwd: "." });
    expect(result.text).toBe("resposta local");
    expect(result.costUsd).toBe(0);
    expect(result.exitCode).toBe(0);
  });
});
