import { describe, expect, it, vi } from "vitest";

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
