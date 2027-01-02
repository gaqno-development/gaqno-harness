import type { AgentDef, Provider } from "./types.js";

export interface Dispatchable {
  names: string[];
  notes: string[];
}

export async function dispatchable(agents: AgentDef[], providerOf: (id: string) => Provider): Promise<Dispatchable> {
  const checked = await Promise.all(
    agents.map(async ({ name, provider: id }) => {
      const provider = providerOf(id);
      if (provider.handsOn) return { name, ok: true };
      const { ok, detail } = await provider.available().catch((err: Error) => ({ ok: false, detail: err.message }));
      return { name, ok, note: ok ? `${name} só conversa: não lê arquivo, não roda comando e não confere prova. Não mande revisão nem código do repositório para ele` : `${name} está fora: ${detail}` };
    }),
  );
  return { names: checked.filter((c) => c.ok).map((c) => c.name), notes: checked.flatMap((c) => c.note ?? []) };
}

export async function unavailable(agent: AgentDef | undefined, providerOf: (id: string) => Provider): Promise<string | undefined> {
  if (!agent) return undefined;
  const { names, notes } = await dispatchable([agent], providerOf);
  return names.length ? undefined : notes[0];
}
