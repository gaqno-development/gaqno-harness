import { describe, expect, it } from "vitest";
import type { PendingPermission } from "../src/live.js";
import { cleanText } from "../src/sanitize.js";
import { applyPermissionKey, initialPermissionUi, openPermission, renderPermissionCard, type PermissionUi } from "../src/tui/permission-view.js";

const size = { width: 80, height: 24 };
const req = (over: Partial<PendingPermission> = {}): PendingPermission => ({
  seq: 1, key: "k1", requestId: "r1", runId: "run-1", agent: "dev", epic: "DEMO-1", task: "rodar testes", toolName: "Bash", input: { command: "npm test" }, ...over,
});
const card = (r: PendingPermission, ui: Partial<PermissionUi> = {}, s = size) => renderPermissionCard([r], { ...initialPermissionUi(), key: r.key, ...ui }, s);
const press = (keys: string[], pending: PendingPermission[], ui: PermissionUi = openPermission(pending)) => {
  const answers: unknown[] = [];
  for (const k of keys) {
    const r = applyPermissionKey(ui, k, pending, size);
    ui = r.ui;
    if (r.answer) answers.push(r.answer);
  }
  return { ui, answers };
};

describe("cleanText", () => {
  it("escape, bidi, C1, largura zero e espaço falso viram marca visível; texto normal fica", () => {
    expect(cleanText("ls\u001b[2K\rrm")).toBe("ls⟨U+001B⟩[2K⟨U+000D⟩rm");
    expect(cleanText("a\u202eb\u2066c\u009bd\u200be\u00a0f\u3164g")).toBe("a⟨U+202E⟩b⟨U+2066⟩c⟨U+009B⟩d⟨U+200B⟩e⟨U+00A0⟩f⟨U+3164⟩g");
    expect(cleanText("ação ✓ 日本 'x'\n\tfim")).toBe("ação ✓ 日本 'x'\n    fim");
  });
});

describe("cartão de permissão", () => {
  it("mostra agente, épico, ferramenta, comando inteiro e os outros parâmetros", () => {
    const out = card(req({ input: { command: `echo ${"x".repeat(200)}FIM`, dangerouslyDisableSandbox: true } }));
    expect(out).toContain("dev");
    expect(out).toContain("DEMO-1");
    expect(out).toContain("Bash");
    expect(out).toContain("dangerouslyDisableSandbox");
    expect(out.replace(/\n\s*[│┊] /g, "")).toContain(`${"x".repeat(200)}FIM`);
    expect(out).not.toContain("CORTADO");
  });

  it("Edit mostra caminho e diff; Write mostra o conteúdo", () => {
    const edit = card(req({ toolName: "Edit", input: { file_path: "/tmp/a.ts", old_string: "antes", new_string: "depois\nfim", replace_all: true } }));
    for (const t of ["/tmp/a.ts", "- antes", "+ depois", "+ fim", "replace_all"]) expect(edit).toContain(t);
    expect(card(req({ toolName: "Write", input: { file_path: "/tmp/b", content: "corpo" } }))).toContain("+ corpo");
  });

  it("pedido grande avisa que está cortado, rola até o fim e cabe na altura", () => {
    const big = req({ input: { command: Array.from({ length: 80 }, (_, i) => `linha${i + 1}`).join("\n") } });
    expect(card(big)).toContain("CORTADO");
    expect(card(big)).not.toContain("linha80");
    const { ui } = press(Array(20).fill("\u001b[6~"), [big]);
    const end = renderPermissionCard([big], ui, size);
    expect(end).toContain("linha80");
    expect(end).toContain("CORTADO"); // ainda há linhas acima
    for (const height of [8, 12, 24, 50]) expect(card(big, {}, { width: 80, height }).split("\n").length).toBeLessThanOrEqual(height);
  });

  it("caractere escondido é denunciado e nenhum controle chega ao terminal", () => {
    const out = card(req({ agent: "d\u001b]0;x\u0007ev", input: { command: "ls \u202e \u001b[1A" } }));
    expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(out).toContain("caracteres invisíveis");
  });

  it("caractere largo conta duas colunas e a linha não passa da tela", () => {
    const row = card(req({ input: { command: "日".repeat(100) } })).split("\n").find((l) => l.includes("日"))!;
    expect((row.match(/日/g)!.length) * 2).toBeLessThanOrEqual(78);
  });
});

describe("teclas do cartão", () => {
  it("Enter sozinho não aprova; número só escolhe; número e Enter respondem", () => {
    const p = [req()];
    expect(press(["\r", "\r", "y", "a", " "], p).answers).toEqual([]);
    expect(press(["1"], p).answers).toEqual([]);
    expect(press(["1", "\r"], p).answers).toEqual([{ key: "k1", decision: { behavior: "allow" } }]);
    expect(press(["2", "\r"], p).answers).toEqual([{ key: "k1", decision: { behavior: "allow", remember: true } }]);
  });

  it("negar pede o motivo, e as teclas do motivo são só texto", () => {
    const { answers } = press(["3", "\r", ..."1 nãx\u007fo", "\r"], [req()]);
    expect(answers).toEqual([{ key: "k1", decision: { behavior: "deny", message: "1 não" } }]);
    const back = press(["3", "\r", "x", "\u001b"], [req()]);
    expect(back.answers).toEqual([]);
    expect(back.ui.open).toBe(true);
  });

  it("se o pedido da tela sai da fila, o Enter seguinte não cai no próximo", () => {
    const chosen = press(["1"], [req(), req({ key: "k2" })]).ui;
    const after = applyPermissionKey(chosen, "\r", [req({ key: "k2" })], size);
    expect(after.answer).toBeUndefined();
    expect(after.ui.key).toBe("k2");
    expect(after.ui.choice).toBeUndefined();
  });

  it("se o pedido sai enquanto o motivo é digitado, o resto da frase não decide o próximo", () => {
    const typing = press(["3", "\r", "n"], [req(), req({ key: "k2" })]).ui;
    const after = press([..."ão 1 vez", "\r", "\r"], [req({ key: "k2" })], typing);
    expect(after.answers).toEqual([]);
    expect([after.ui.key, after.ui.choice]).toEqual(["k2", undefined]);
  });

  it("setas trocam de pedido e zeram a escolha; Esc sai sem responder", () => {
    const p = [req(), req({ key: "k2" })];
    const { ui } = press(["1", "\u001b[C"], p);
    expect([ui.key, ui.choice]).toEqual(["k2", undefined]);
    expect(press(["1", "\u001b"], p)).toMatchObject({ answers: [], ui: { open: false } });
  });

  it("tela pequena demais para mostrar o pedido não decide", () => {
    const tiny = { width: 80, height: 6 };
    expect(card(req(), {}, tiny)).toContain("aumente o terminal");
    const chosen = { ...initialPermissionUi(), open: true, key: "k1", choice: 1 as const };
    expect(applyPermissionKey(chosen, "\r", [req()], tiny).answer).toBeUndefined();
  });
});
