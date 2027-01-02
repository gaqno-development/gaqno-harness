import { afterEach, describe, expect, it, vi } from "vitest";
import { ollamaModels } from "../src/connections/models.js";
import { ollamaProvider } from "../src/providers.js";

describe("ollama", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lista os modelos do servidor; servidor fora do ar não é lista vazia", async () => {
    const up = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ models: [{ name: "llama3.1" }, { name: "qwen2.5-coder" }] }) })) as unknown as typeof fetch;
    expect(await ollamaModels("http://localhost:11434", up)).toEqual(["llama3.1", "qwen2.5-coder"]);
    const down = vi.fn(async () => Promise.reject(new Error("ECONNREFUSED"))) as unknown as typeof fetch;
    expect(await ollamaModels("http://localhost:11434", down)).toBeUndefined();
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
