import { describe, expect, it, vi } from "vitest";

// No Windows, sob pressão de recursos, o spawn do git pode LANÇAR na hora
// (EIO síncrono) em vez de emitir 'error' — foi o crash da TUI em
// 2026-12-30 21:14. recentCommits é decorativo: nunca pode derrubar nada.
vi.mock("node:child_process", () => ({
  spawn: () => {
    const err = new Error("spawn EIO") as NodeJS.ErrnoException;
    err.code = "EIO";
    throw err;
  },
}));

import { recentCommits } from "../src/board.js";

describe("recentCommits sob spawn hostil", () => {
  it("spawn lançando EIO síncrono resolve [] — nunca rejeita", async () => {
    await expect(recentCommits("/qualquer")).resolves.toEqual([]);
  });
});
