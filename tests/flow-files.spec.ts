import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentFiles, loadAgentFiles } from "../src/filetree.js";
import { flowNodes, parseFlow } from "../src/flow.js";
import { visibleWidth } from "../src/theme.js";
import type { TranscriptEvent } from "../src/transcript.js";
import { initialTuiState, renderEpicDetail, type TuiData, type TuiState } from "../src/tui.js";
import { applyDetailKey } from "../src/tui/detail-state.js";
import { detailScroll, selectedAgent } from "../src/tui/detail-view.js";
import { fileTreeLines } from "../src/tui/files-view.js";
import { flowLines } from "../src/tui/flow-view.js";
import { enqueueTurn } from "../src/tui/state.js";
import type { RunRecord } from "../src/types.js";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
const run = (p: Partial<RunRecord>): RunRecord => ({ id: p.agent ?? "r", agent: "dev", provider: "claude-code", mode: "dispatch", task: "t", epic: "E-1", card: "E-2", startedAt: at(30), durationMs: 60_000, exitCode: 0, output: "feito", ...p });
const tool = (name: string, detail: string): TranscriptEvent => ({ t: "tool", id: detail, name, summary: `${name}: ${detail}` });
const STAGES = [{ etapa: "Produto", agentes: ["po"] }, { etapa: "Engenharia", agentes: ["dev", "revisor", "qa"] }];

describe("fluxo dos agentes", () => {
  const states = (runs: RunRecord[]) => Object.fromEntries(flowNodes(runs, STAGES).map((n) => [n.agent, n.state]));

  it("cada etapa mostra em que pé está, e quem não rodou aguarda", () => {
    expect(states([run({}), run({ agent: "revisor", status: "running", startedAt: at(5) })])).toEqual({ po: "idle", dev: "ok", revisor: "running", qa: "idle" });
  });
  it("dev rodando de novo depois do parecer devolve a revisão para refazer", () => {
    const back = [run({}), run({ agent: "revisor", startedAt: at(20) }), run({ id: "dev2", startedAt: at(10) })];
    expect(states(back)).toMatchObject({ dev: "ok", revisor: "redo" });
  });
  it("falha, cancelado e dono morto não aparecem como entrega", () => {
    expect(states([run({ exitCode: 1 }), run({ agent: "revisor", status: "cancelled", startedAt: at(5) }), run({ agent: "qa", status: "running", orphan: true, startedAt: at(1) })])).toMatchObject({ dev: "failed", revisor: "cancelled", qa: "failed" });
  });
  it("agente fora do fluxo entra no fim; sem fluxo, vale a ordem de chamada", () => {
    expect(flowNodes([run({ agent: "outro" })], STAGES).map((n) => n.agent)).toEqual(["po", "dev", "revisor", "qa", "outro"]);
    expect(flowNodes([run({ agent: "b", startedAt: at(1) }), run({ agent: "a" })]).map((n) => n.agent)).toEqual(["a", "b"]);
  });
  it("fluxo.json com formato errado diz o que era esperado", () => {
    expect(parseFlow(JSON.stringify(STAGES))).toEqual(STAGES);
    expect(() => parseFlow('[{"etapa":1}]')).toThrow("esperado");
  });
  it("caixas quando cabem, uma linha quando não cabem", () => {
    const draw = (width: number, height: number, runs = [run({})], frame = 0) => flowLines({ title: "E-2", runs, stages: STAGES, maestroBusy: false, now: NOW, frame }, width, height);
    const wide = draw(120, 40);
    expect(wide.join("\n")).toMatch(/PRODUTO +ENGENHARIA/);
    expect(new Set(wide.slice(2, 6).map(visibleWidth)).size).toBe(1);
    const narrow = draw(60, 60);
    expect(narrow.join("\n").match(/╭/g)).toHaveLength(5);
    expect(narrow.join("\n")).toContain("╰─▶│");
    expect(Math.max(...narrow.map(visibleWidth))).toBeLessThanOrEqual(60);
    expect(draw(60, 24)[1]).toContain("✓ maestro ─▶ ○ po ─▶ ✓ dev");
    const working = [run({ status: "running" })];
    const plain = (lines: string[]) => lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").replace(/[⠀-⣿]/g, "*"));
    expect(plain(draw(120, 40, working, 1))).toEqual(plain(draw(120, 40, working, 4)));
  });
});

describe("arquivos do agente", () => {
  it("editado vence lido, o último usado é o de agora, e o Bash só conta arquivo do repositório", () => {
    const events = [tool("Read", "/repo/src/a.ts"), tool("Edit", "/repo/src/a.ts"), tool("Read", "/repo/src/a.ts"), tool("Bash", "cd /repo; cat src/b.ts nada.ts | head")];
    const { files } = agentFiles(run({ cwd: "/repo", status: "running" }), events, "/repo", [], new Set(["src/a.ts", "src/b.ts"]));
    expect(files).toEqual([{ path: "src/a.ts", kind: "changed" }, { path: "src/b.ts", kind: "read", active: true }]);
    expect(agentFiles(run({ cwd: "/repo" }), events, "/repo", [], new Set()).files.some((f) => f.active)).toBe(false);
  });
  it("o git traz o que mudou desde o início do run: com commit, sem commit e novo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "files-"));
    const git = (args: string[], date?: string) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, env: { ...process.env, ...(date ? { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } : {}) } });
    mkdirSync(join(dir, "src"));
    git(["init", "-q"]);
    for (const f of ["antes", "commit", "solto", "some"]) writeFileSync(join(dir, "src", f), "1\n");
    git(["add", "."]);
    git(["commit", "-qm", "base"], at(60));
    writeFileSync(join(dir, "src/commit"), "1\n2\n");
    git(["commit", "-qam", "do agente"], at(29.5));
    const before = await loadAgentFiles(run({ cwd: dir }), [], true);
    writeFileSync(join(dir, "src/solto"), "2\n");
    writeFileSync(join(dir, "novo"), "x");
    git(["rm", "-q", "src/some"]);
    const byPath = async (open: boolean) => Object.fromEntries((await loadAgentFiles(run({ cwd: dir }), [], open)).files.map((f) => [f.path, `${f.kind} +${f.added} -${f.removed}`]));
    expect(before.files.map((f) => f.path)).toEqual(["src/commit"]);
    expect(await byPath(true)).toEqual({ "src/commit": "changed +1 -0", "src/solto": "changed +1 -1", "src/some": "deleted +0 -1", novo: "new +undefined -undefined" });
    expect(await byPath(false)).toEqual({ "src/commit": "changed +1 -0" });
  });
  it("agente que nasceu fora do repositório: vale o repositório que ele mais usou", async () => {
    const home = mkdtempSync(join(tmpdir(), "home-"));
    const repo = join(home, "app");
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/x.ts"), "1");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const found = await loadAgentFiles(run({ cwd: home }), [tool("Bash", `cd ${repo}; cat src/x.ts`), tool("Read", join(repo, "src/x.ts"))], true);
    expect(found.root.endsWith("/app")).toBe(true);
    expect(found.files.map((f) => f.path)).toEqual(["src/x.ts"]);
  });
  it("fora de repositório a árvore ainda mostra o que a transcrição diz", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nogit-"));
    expect((await loadAgentFiles(run({ cwd: dir }), [tool("Read", join(dir, "x.md"))], true)).files).toEqual([{ path: "x.md", kind: "read" }]);
  });
  it("junta pastas de um filho só, respeita largura e altura, e o arquivo em uso nunca sai", () => {
    const files = [{ path: "src/pages/codes/a.tsx", kind: "changed" as const, added: 12, removed: 4, active: true }, ...Array.from({ length: 30 }, (_, i) => ({ path: `docs/${i}.md`, kind: "read" as const }))];
    const lines = fileTreeLines({ runId: "r", root: "/repo", files }, "dev", 0, 44, 14);
    expect(lines.join("\n")).toContain("src/pages/codes/");
    expect(lines.join("\n")).toMatch(/a\.tsx.*\+12 -4 agora/);
    expect(lines.at(-1)).toMatch(/… \+\d+ arquivos/);
    expect(lines.length).toBeLessThanOrEqual(14);
    for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(44);
  });
});

describe("agente escolhido no épico", () => {
  const child = (key: string) => ({ key, summary: key, status: "Em desenvolvimento", type: "Task", category: "indeterminate" as const, created: at(99), updated: at(9) });
  const data: TuiData = { records: [run({ agent: "dev" }), run({ agent: "revisor", startedAt: at(20) }), run({ agent: "qa", card: undefined, startedAt: at(10) })], commits: [], detail: { children: [child("E-2")], v2runs: [] }, flow: STAGES, files: { runId: "revisor", root: "/repo", files: [{ path: "a.ts", kind: "read" }] } };
  const detail: TuiState = { ...initialTuiState(), view: "detail", detailKey: "E-1" };
  const press = (s: TuiState, key: string, h = 40) => applyDetailKey(s, key, data, detailScroll(data, s, NOW, 200, h))!.state;

  it("↑/↓ anda pelos agentes na ordem da tela e Enter abre a conversa", () => {
    expect(selectedAgent(data, detail)?.id).toBe("revisor");
    const down = press(detail, "\u001b[B");
    expect(selectedAgent(data, down)?.id).toBe("dev");
    expect(selectedAgent(data, press(down, "\u001b[B"))?.id).toBe("qa");
    expect(press(down, "\r")).toMatchObject({ view: "session", session: { open: "dev" } });
  });
  it("rodada encerrada não parece card concluído: sem ✓, e o card aberto sem agente avisa", () => {
    const screen = (d: TuiData) => renderEpicDetail({ ...d, flow: undefined }, detail, NOW, 200, 40);
    const ended = screen({ ...data, records: [run({ agent: "dev", status: "done", thinking: "pensando" })] });
    expect(ended).toMatch(/E-2.*Em desenvolvimento[\s\S]*⏸ não concluído e sem agente há [\s\S]*• dev.*rodada encerrada/);
    expect(ended).not.toMatch(/✓ dev via|pensando/);
    expect(screen({ ...data, records: [run({ agent: "dev", status: "done" }), run({ id: "r9", agent: "qa", status: "running" })] })).not.toContain("⏸");
    expect(screen({ ...data, records: [run({ agent: "dev", status: "done" })], detail: { children: [{ ...child("E-2"), category: "done" }], v2runs: [] } })).not.toContain("⏸");
  });
  it("o escolhido fica visível, a tela não estoura, e a árvore aparece ao lado ou embaixo", () => {
    for (const [w, h] of [[200, 40], [130, 24], [100, 30], [80, 24]] as const) {
      let s = detail;
      for (let i = 0; i < 3; i++) {
        const lines = renderEpicDetail(data, s, NOW, w, h).split("\n");
        expect(lines.length).toBeLessThanOrEqual(h);
        for (const l of lines) expect(visibleWidth(l)).toBeLessThan(w);
        expect(lines.some((l) => /❯ . (dev|revisor|qa) via/.test(l))).toBe(true);
        expect(lines.join("\n")).toContain("ARQUIVOS");
        s = applyDetailKey(s, "\u001b[B", data, detailScroll(data, s, NOW, w, h))!.state;
      }
    }
  });
});

describe("fila do Maestro", () => {
  it("a fala da pessoa passa na frente das automáticas, na ordem em que foi feita", () => {
    const q = [{ text: "auto", auto: true }, { text: "1" }, { text: "2" }].reduce(enqueueTurn, [] as ReturnType<typeof enqueueTurn>);
    expect(q.map((t) => t.text)).toEqual(["1", "2", "auto"]);
  });
});
