import { describe, expect, it } from "vitest";
import { initialScroll, scrollKey, scrollWindow, wrapText, type ScrollState } from "../src/tui/scroll.js";

const UP = "\u001b[A";
const DOWN = "\u001b[B";
const PGUP = "\u001b[5~";
const PGDN = "\u001b[6~";
const HOME = "\u001b[H";
const END = "\u001b[F";
const lines = (n: number) => Array.from({ length: n }, (_, i) => `l${i}`);
const press = (s: ScrollState, key: string, follow: boolean) => scrollKey(s, key, follow)!;

describe("wrapText", () => {
  it("quebra por palavra e, sem espaço, no limite, sem perder caractere", () => {
    expect(wrapText("um dois tres", 8)).toEqual(["um dois", "tres"]);
    expect(wrapText("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrapText("a\n\nb", 10)).toEqual(["a", "", "b"]);
  });
  it("emoji ocupa duas células e nunca é partido", () => {
    expect(wrapText("🎼🎼🎼", 4)).toEqual(["🎼🎼", "🎼"]);
  });
  it("tira ANSI e controle que quebrariam o quadro", () => {
    expect(wrapText("\u001b[31mvermelho\u001b[0m\u001b[2J\r\n\tx", 20)).toEqual(["vermelho", "  x"]);
  });
});

describe("rolagem do topo (console)", () => {
  it("anda por linha e por página, e para nas pontas", () => {
    let s = scrollWindow(lines(100), initialScroll(), 10, false).scroll;
    s = press(s, DOWN, false);
    expect(scrollWindow(lines(100), s, 10, false).visible[0]).toBe("l1");
    s = press(s, PGDN, false);
    expect(s.top).toBe(11);
    s = press(s, END, false);
    s = press(s, DOWN, false);
    expect(scrollWindow(lines(100), s, 10, false).visible).toEqual(lines(100).slice(90));
    expect(press(s, UP, false).top).toBe(89);
    expect(press(s, HOME, false).top).toBe(0);
  });
  it("tecla que não é de rolagem volta undefined", () => {
    expect(scrollKey(initialScroll(), "x", false)).toBeUndefined();
  });
});

describe("rolagem que segue o fim (thinking)", () => {
  it("segue o fim; subir pausa e o texto novo não move a janela; End retoma", () => {
    let s = scrollWindow(lines(50), initialScroll(), 10, true).scroll;
    const grown = scrollWindow(lines(60), s, 10, true);
    expect(grown.visible.at(-1)).toBe("l59");
    s = press(grown.scroll, UP, true);
    const paused = scrollWindow(lines(80), s, 10, true);
    expect(paused.visible[0]).toBe("l49");
    expect(paused.paused).toBe(true);
    const back = scrollWindow(lines(80), press(paused.scroll, END, true), 10, true);
    expect(back.visible.at(-1)).toBe("l79");
    expect(back.paused).toBe(false);
  });
  it("descer até o fim retoma o seguimento", () => {
    let s = scrollWindow(lines(50), initialScroll(), 10, true).scroll;
    s = press(press(s, PGUP, true), PGDN, true);
    expect(s.top).toBeUndefined();
  });
  it("conteúdo que cabe inteiro não pausa", () => {
    const s = scrollWindow(lines(3), initialScroll(), 10, true).scroll;
    expect(press(s, UP, true).top).toBeUndefined();
  });
});
