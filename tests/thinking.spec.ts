import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseClaudeStream, parseCodexStream } from "../src/providers.js";
import { runAndRecord } from "../src/run.js";
import type { Provider } from "../src/types.js";

describe("parseClaudeStream (stream-json do Claude Code)", () => {
  it("extrai thinking, texto, custo e tokens dos eventos", () => {
    const stdout = [
      JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "vou inspecionar o repo antes" }] } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "parte um" }] } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "agora o teste" }, { type: "text", text: " e dois" }] } }),
      JSON.stringify({ type: "result", result: "resposta final", total_cost_usd: 0.42, usage: { input_tokens: 100, output_tokens: 50 } }),
    ].join("\n");
    const parsed = parseClaudeStream(stdout);
    expect(parsed.thinking).toContain("vou inspecionar o repo antes");
    expect(parsed.thinking).toContain("agora o teste");
    expect(parsed.text).toBe("resposta final");
    expect(parsed.costUsd).toBe(0.42);
    expect(parsed.tokensUsed).toBe(150);
  });

  it("sem result, o texto é a soma dos blocos de texto", () => {
    const stdout = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "só texto" }] } });
    expect(parseClaudeStream(stdout).text).toBe("só texto");
  });

  it("a última ferramenta usada vira a atividade ao vivo do run", () => {
    const stdout = [
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "src/app.ts" } }] } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "git status --short" } }] } }),
    ].join("\n");
    expect(parseClaudeStream(stdout).activity).toBe("Bash: git status --short");
  });
});

describe("parseCodexStream (--json do Codex)", () => {
  it("extrai reasoning como thinking e agent_message como texto", () => {
    const stdout = [
      JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "pensando no plano" } }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "feito" } }),
    ].join("\n");
    const parsed = parseCodexStream(stdout);
    expect(parsed.thinking).toBe("pensando no plano");
    expect(parsed.text).toBe("feito");
  });

  it("saída sem JSONL cai pro texto cru", () => {
    expect(parseCodexStream("resposta direta").text).toBe("resposta direta");
  });
});

describe("runAndRecord com thinking ao vivo", () => {
  it("o progresso grava o thinking parcial no record ANTES do fim, e o final persiste o thinking", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-runs-"));
    let midRunThinking = "";
    const provider: Provider = {
      id: "stub",
      available: async () => ({ ok: true, detail: "" }),
      run: async (input) => {
        await input.onProgress?.({ thinking: "pensando parcial…" });
        const files = await import("node:fs/promises").then((fs) => fs.readdir(dir));
        const raw = await readFile(join(dir, files[0]), "utf8");
        midRunThinking = (JSON.parse(raw) as { thinking?: string }).thinking ?? "";
        return { text: "pronto", exitCode: 0, durationMs: 5, thinking: "raciocínio completo" };
      },
    };
    const record = await runAndRecord(dir, { agent: "dev", provider, mode: "dispatch", task: "t", prompt: "p", cwd: process.cwd() });
    expect(midRunThinking).toBe("pensando parcial…");
    expect(record.thinking).toBe("raciocínio completo");
  });
});
