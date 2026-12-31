import { describe, expect, it } from "vitest";
import { commitInput, editInput, emptyInput, inputLines, recallHistory, type InputEditor } from "../src/tui/input.js";

const UP = "\u001b[A";
const DOWN = "\u001b[B";
const RIGHT = "\u001b[C";
const LEFT = "\u001b[D";
const type = (keys: string[], from: InputEditor = emptyInput()): InputEditor => keys.reduce((e, k) => editInput(e, k).editor, from);

describe("editInput: cursor e edição", () => {
  it("insere no cursor depois de ←, Home, End, Ctrl+A e Ctrl+E", () => {
    let e = type([..."ola"]);
    e = type([LEFT, "X"], e);
    expect(e.text).toBe("olXa");
    e = type(["\u001b[H", "1", "\u001b[F", "2", "\u0001", "3", "\u0005", "4"], e);
    expect(e.text).toBe("31olXa24");
    expect(type([LEFT, RIGHT, "!"], e).text).toBe("31olXa24!");
  });

  it("Backspace e Delete apagam em volta do cursor, sem passar das pontas", () => {
    const e = type([..."abc", LEFT]);
    expect(type(["\u007f"], e).text).toBe("ac");
    expect(type(["\b"], e).text).toBe("ac");
    expect(type(["\u001b[3~"], e).text).toBe("ab");
    expect(type(["\u007f"], emptyInput()).text).toBe("");
  });

  it("Ctrl+U apaga até o começo e Ctrl+W apaga a palavra anterior", () => {
    const e = type([..."despacha o dev"]);
    expect(type(["\u0017"], e).text).toBe("despacha o ");
    expect(type(["\u0017", "\u0017"], e).text).toBe("despacha ");
    expect(type([LEFT, LEFT, LEFT, "\u0015"], e).text).toBe("dev");
  });

  it("emoji e acento andam por code point: nenhum par substituto fica pela metade", () => {
    const e = type(["é", "🎼", "ç"]);
    expect(e.text).toBe("é🎼ç");
    expect(type([LEFT, "\u007f"], e).text).toBe("éç");
    expect(type([LEFT, LEFT, "a"], e).text).toBe("éa🎼ç");
  });

  it("Enter, Esc e sequência desconhecida voltam como não tratados e não mudam o texto", () => {
    const e = type([..."oi"]);
    for (const key of ["\r", "\u001b", "\u001b[15~", "\u001bb"]) expect(editInput(e, key)).toEqual({ editor: e, handled: false });
  });
});

describe("editInput: colagem", () => {
  it("Enter dentro da colagem vira quebra de linha, CRLF conta uma vez, e o texto entra no cursor", () => {
    const pasted = type([..."[]", LEFT, "\u001b[200~", "a", "\r", "\n", "b", "\r", "\t", "🎼", "\u001b[201~"]);
    expect(pasted.text).toBe("[a\nb\n\t🎼]");
    expect(pasted.paste).toBeUndefined();
    expect(type(["!"], pasted).text).toBe("[a\nb\n\t🎼!]");
  });

  it("durante a colagem toda tecla é tratada, inclusive o Enter", () => {
    const e = type(["\u001b[200~", "x"]);
    expect(editInput(e, "\r").handled).toBe(true);
    expect(editInput(e, UP).handled).toBe(true);
  });
});

describe("editInput: histórico", () => {
  const withHistory = () => {
    const first = commitInput(type([..."um"])).editor;
    return commitInput(type([..."dois"], first)).editor;
  };

  it("com o input vazio, ↑ e ↓ voltam como não tratados", () => {
    expect(editInput(withHistory(), UP).handled).toBe(false);
    expect(editInput(withHistory(), DOWN).handled).toBe(false);
  });

  it("com texto, ↑ percorre os anteriores e ↓ devolve o rascunho", () => {
    let e = type([..."rasc"], withHistory());
    e = type([UP], e);
    expect(e.text).toBe("dois");
    e = type([UP, UP], e);
    expect(e.text).toBe("um");
    e = type([DOWN, DOWN], e);
    expect(e.text).toBe("rasc");
  });

  it("recallHistory começa a navegação no input vazio; de volta ao rascunho vazio, ↓ fica livre", () => {
    let e = recallHistory(withHistory(), -1);
    expect(e.text).toBe("dois");
    expect(editInput(e, DOWN).handled).toBe(true);
    e = type([DOWN], e);
    expect(e.text).toBe("");
    expect(editInput(e, DOWN).handled).toBe(false);
  });

  it("commitInput devolve o texto aparado, limpa o input e não repete a última entrada", () => {
    const a = commitInput(type([..." oi "]));
    expect(a.text).toBe("oi");
    expect(a.editor).toEqual({ ...emptyInput(), history: ["oi"] });
    expect(commitInput(type([..."oi"], a.editor)).editor.history).toEqual(["oi"]);
    expect(commitInput(a.editor)).toEqual({ text: "", editor: a.editor });
  });
});

describe("inputLines", () => {
  it("quebra o texto longo, mostra o cursor no lugar certo e respeita a largura", () => {
    const lines = inputLines("> ", { ...emptyInput(), text: "a".repeat(50), cursor: 0 }, 20);
    expect(lines[0].startsWith("> ▌a")).toBe(true);
    expect(lines.length).toBeGreaterThan(2);
    for (const l of lines) expect([...l].length).toBeLessThanOrEqual(20);
    expect(lines.join("").replace(/[^a]/g, "")).toHaveLength(50);
  });

  it("colagem alta mostra a janela em volta do cursor", () => {
    const text = Array.from({ length: 30 }, (_, i) => `linha ${i}`).join("\n");
    const lines = inputLines("> ", { ...emptyInput(), text, cursor: text.length }, 40, 6);
    expect(lines).toHaveLength(6);
    expect(lines.join("\n")).toContain("linha 29▌");
  });
});
