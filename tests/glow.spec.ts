import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setColorEnabled } from "../src/theme.js";
import { animateLines } from "../src/tui/animate.js";
import { flowLines } from "../src/tui/flow-view.js";
import { glow } from "../src/tui/glow.js";
import type { RunRecord } from "../src/types.js";

const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const working: RunRecord = { id: "r", agent: "dev", provider: "fake", mode: "dispatch", task: "t", status: "running", startedAt: new Date(NOW - 60_000).toISOString(), durationMs: 0, exitCode: 0, output: "" };
const scene = (runs: RunRecord[]) => flowLines({ title: "PROJX-1", runs, maestroBusy: false, now: NOW, frame: 0 }, 120, 40);

describe("luz que percorre o fluxo", () => {
  beforeEach(() => setColorEnabled(true));
  afterEach(() => setColorEnabled(false));

  it("anda pelo texto inteiro sem mudar nenhum caractere", () => {
    const frames = Array.from({ length: 9 }, (_, i) => glow("╭────╮", i));
    expect(new Set(frames).size).toBe(9);
    expect(frames.map(plain)).toEqual(Array(9).fill("╭────╮"));
    expect(glow("╭────╮", 9)).toBe(frames[0]);
  });

  it("o relógio leve move seta e borda de quem trabalha, entre um desenho e outro", () => {
    const lines = scene([working]);
    const moved = animateLines(lines, 2);
    expect([...moved.keys()]).toEqual([1, 2, 4]);
    for (const [i, line] of moved) if (i !== 2) expect(plain(line)).toBe(plain(lines[i]));
  });

  it("com todos parados, nada se mexe", () => {
    expect(animateLines(scene([{ ...working, status: undefined }]), 2).size).toBe(0);
  });

  it("sem cor, sai o texto puro", () => {
    setColorEnabled(false);
    expect(glow("╭──╮", 2)).toBe("╭──╮");
  });
});
