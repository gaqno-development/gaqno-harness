import { AiMemoryClient } from "../aimemory.js";
import type { Connection } from "./types.js";

/** O BRAIN é opcional: sem ele, o harness usa a memória local. */
export const memoryConnection: Connection = {
  id: "ai-memory",
  label: "BRAIN",
  group: "memory",
  async check() {
    const up = await new AiMemoryClient().available().catch(() => false);
    return up ? { state: "ok", detail: "ai-memory acessível" } : { state: "offline", detail: "ai-memory não detectado; a memória fica local" };
  },
  nextStep: () => undefined,
};
