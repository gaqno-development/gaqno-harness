import { describe, expect, it } from "vitest";
import { completionAt } from "../src/tui/complete.js";
import { openCompletion } from "../src/tui/session-keys.js";
import { initialTuiState } from "../src/tui/state.js";

const typing = (input: string) => ({ ...initialTuiState(), view: "session" as const, input });
const names = (input: string) => openCompletion(typing(input), undefined)?.items.map((item) => item.value.trim());

describe("o menu de comandos", () => {
  it("aparece na hora, sem esperar a lista de arquivos da pasta", () => {
    expect(names("/")).toContain("/doctor");
    expect(names("/do")).toEqual(["/doctor"]);
  });

  it("aceita maiúscula", () => {
    expect(completionAt("/DO", undefined, { files: [], agents: [] })?.items[0].value).toBe("/doctor");
  });

  it("arquivo e agente esperam a leitura, sem erro", () => {
    expect(names("@src")).toBeUndefined();
    expect(names("/model ")).toBeUndefined();
  });
});
