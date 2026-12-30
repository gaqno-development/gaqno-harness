import { afterEach, describe, expect, it } from "vitest";
import { padEndVisible, progressBarColored, setColorEnabled, usageBar, visibleWidth } from "../src/theme.js";

describe("theme", () => {
  afterEach(() => setColorEnabled(false));

  it("sem cor, tudo é texto puro (pipe, log, teste)", () => {
    setColorEnabled(false);
    expect(progressBarColored(1, 2, 8)).toBe("████░░░░");
    expect(usageBar(3, 4, 8)).toBe("██████░░");
  });

  it("com cor, a barra ganha ANSI mas a largura visível é a mesma", () => {
    setColorEnabled(true);
    const bar = progressBarColored(2, 2, 8);
    expect(bar).toContain("\x1b[");
    expect(visibleWidth(bar)).toBe(8);
    expect(visibleWidth(padEndVisible(bar, 12))).toBe(12);
  });
});
