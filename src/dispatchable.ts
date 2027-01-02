import type { AgentDef, Provider } from "./types.js";

export interface Dispatchable {
  names: string[];
  notes: string[];
}

export function handsRefusal(agent: string, provider: Provider): string | undefined {
  if (provider.handsOn) return undefined;
  return `despacho recusado: ${agent} roda no ${provider.id}, que só conversa (não lê arquivo, não roda comando e não confere prova). Mande o trabalho para um agente que mexe na máquina; com ${agent}, só conversa direta`;
}

export async function dispatchable(agents: AgentDef[], providerOf: (id: string) => Provider): Promise<Dispatchable> {
  const checked = agents.map(({ name, provider: id }) => ({ name, note: handsRefusal(name, providerOf(id)) }));
  return { names: checked.filter((c) => !c.note).map((c) => c.name), notes: checked.flatMap((c) => c.note ?? []) };
}

export async function unavailable(agent: AgentDef | undefined, providerOf: (id: string) => Provider): Promise<string | undefined> {
  if (!agent) return undefined;
  const { names, notes } = await dispatchable([agent], providerOf);
  return names.length ? undefined : notes[0];
}
