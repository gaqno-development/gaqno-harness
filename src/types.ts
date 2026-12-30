/** Tipos centrais do harness. Um Provider executa um prompt; um Agent declara quem executa e com que papel. */

export interface ProviderRunInput {
  prompt: string;
  model?: string;
  cwd: string;
  timeoutMs?: number;
}

export interface ProviderRunResult {
  text: string;
  exitCode: number;
  durationMs: number;
  costUsd?: number;
}

export interface Provider {
  id: string;
  /** Checagem barata de disponibilidade (binário no PATH ou chave no ambiente). */
  available(): Promise<{ ok: boolean; detail: string }>;
  run(input: ProviderRunInput): Promise<ProviderRunResult>;
}

export interface AgentDef {
  name: string;
  provider: string;
  model?: string;
  skills: string[];
  /** Corpo do arquivo do agente: o prompt do papel. */
  prompt: string;
  file: string;
}

export interface RunRecord {
  id: string;
  agent: string;
  provider: string;
  model?: string;
  mode: "run" | "dispatch";
  /** Chave do épico no tracker (ex.: GAQ-123) quando o run nasce de um despacho de épico. */
  epic?: string;
  /** "running" enquanto o provedor executa (record gravado no início e regravado no fim); ausente = done (records antigos). */
  status?: "running" | "done";
  task: string;
  startedAt: string;
  durationMs: number;
  exitCode: number;
  costUsd?: number;
  output: string;
}
