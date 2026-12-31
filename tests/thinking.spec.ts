import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseClaudeStream, parseCodexStream } from "../src/providers.js";
import { cancelRunById, runAndRecord } from "../src/run.js";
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

describe("cancelamento de runs", () => {
  it("cancelar um run ao vivo mata o processo e o record fecha como cancelado", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-cancel-"));
    let kill: (() => void) | undefined;
    const hanging: Provider = {
      id: "fake",
      available: async () => ({ ok: true, detail: "ok" }),
      run: (input) =>
        new Promise((resolve) => {
          kill = () => resolve({ text: "parcial", exitCode: -1, durationMs: 5 });
          input.onChild?.(() => kill?.());
        }),
    };
    const promise = runAndRecord(dir, { agent: "dev", provider: hanging, mode: "run", task: "tarefa longa" });
    // Espera o record nascer e o provider entregar o cancelamento: prazo fixo falha com a máquina ocupada.
    const listed = await vi.waitFor(async () => {
      const files = await readdir(dir);
      if (!files.length || !kill) throw new Error("ainda não começou");
      return files;
    });
    const id = listed[0].replace(/\.json$/, "");
    expect(await cancelRunById(dir, id)).toBe("killed");
    const record = await promise;
    expect(record.cancelled).toBe(true);
    expect(record.status).toBe("cancelled");
  });

  it("run órfão (processo morto, record preso em running) é limpo pelo cancelamento", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-cancel-"));
    const orphan = { id: "orfao-1", agent: "dev", provider: "fake", mode: "run", task: "x", startedAt: new Date().toISOString(), durationMs: 0, exitCode: 0, output: "", status: "running" };
    await writeFile(join(dir, "orfao-1.json"), JSON.stringify(orphan));
    expect(await cancelRunById(dir, "orfao-1")).toBe("orphan-cleaned");
    const after = JSON.parse(await readFile(join(dir, "orfao-1.json"), "utf8")) as { status: string; cancelled?: boolean };
    expect(after.status).toBe("cancelled");
    expect(after.cancelled).toBe(true);
    expect(await cancelRunById(dir, "nao-existe")).toBe("not-found");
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

  it("thinking longo guarda as 500 linhas mais novas, no parcial e no final", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-runs-"));
    const long = Array.from({ length: 700 }, (_, i) => `passo número ${i + 1}`).join("\n");
    let partial = "";
    const provider: Provider = {
      id: "stub",
      available: async () => ({ ok: true, detail: "" }),
      run: async (input) => {
        await input.onProgress?.({ thinking: long });
        const [file] = await readdir(dir);
        partial = (JSON.parse(await readFile(join(dir, file), "utf8")) as { thinking: string }).thinking;
        return { text: "ok", exitCode: 0, durationMs: 1, thinking: long };
      },
    };
    const record = await runAndRecord(dir, { agent: "dev", provider, mode: "run", task: "t", prompt: "p", cwd: dir });
    for (const text of [partial, record.thinking ?? ""]) {
      expect(text.split("\n")).toHaveLength(500);
      expect(text.endsWith("passo número 700")).toBe(true);
    }
  });
});
