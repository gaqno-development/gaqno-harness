import type { TranscriptEvent } from "./transcript.js";

/** Tipos centrais do harness. Um Provider executa um prompt; um Agent declara quem executa e com que papel. */

export interface ProviderRunInput {
  prompt: string;
  model?: string;
  cwd: string;
  /** Diretórios de plugins do Claude Code a carregar nesta sessão (--plugin-dir). */
  pluginDirs?: string[];
  timeoutMs?: number;
  /** Progresso ao vivo: o provider chama com o texto/thinking/atividade parciais conforme o stream chega. */
  onProgress?: (partial: { text?: string; thinking?: string; activity?: string; sessionId?: string }) => void | Promise<void>;
  /** Eventos da transcrição conforme o stream chega (provider sem stream não chama). */
  onEvents?: (events: TranscriptEvent[]) => void;
  /** Sessão do provider a retomar: o prompt vira a próxima mensagem dela. Só vale com `resumable`. */
  resume?: string;
  /** O provider registra aqui a função que mata o processo filho — é o que permite cancelar o run. */
  onChild?: (kill: () => void) => void;
}

export interface ProviderRunResult {
  text: string;
  /** O raciocínio do modelo, quando o provider o expõe (thinking/reasoning). */
  thinking?: string;
  /** A última ferramenta que o agente usou (ex.: "Bash: git status") — a atividade ao vivo. */
  activity?: string;
  exitCode: number;
  durationMs: number;
  costUsd?: number;
  /** Tokens consumidos (input+output) quando o provedor reporta; alimenta o circuit breaker de orçamento do v2. */
  tokensUsed?: number;
  /** A sessão do provider, para continuar a conversa depois. */
  sessionId?: string;
  /** CPU do processo filho (ms de usuário+sistema, via /proc no Linux). Ausente em provedor via API. */
  cpuMs?: number;
  /** Pico de memória residente do processo filho em MB (VmHWM do /proc). Ausente em provedor via API. */
  peakMemMb?: number;
}

export interface Provider {
  id: string;
  /** O provider sabe retomar uma sessão pelo id (ProviderRunInput.resume). */
  resumable?: boolean;
  /** Checagem barata de disponibilidade (binário no PATH ou chave no ambiente). */
  available(): Promise<{ ok: boolean; detail: string }>;
  run(input: ProviderRunInput): Promise<ProviderRunResult>;
}

export interface AgentDef {
  name: string;
  provider: string;
  model?: string;
  skills: string[];
  /** Plugins do Claude Code que o agente pede (nomes ou nome@marketplace); valem pro provider claude-code. */
  plugins?: string[];
  /** Corpo do arquivo do agente: o prompt do papel. */
  prompt: string;
  file: string;
}

export interface RunRecord {
  id: string;
  agent: string;
  provider: string;
  model?: string;
  mode: "run" | "dispatch" | "improve";
  /** Chave do épico no tracker (ex.: GAQ-123) quando o run nasce de um despacho de épico. */
  epic?: string;
  /** "running" enquanto o provedor executa (record gravado no início e regravado no fim); ausente = done (records antigos). */
  status?: "running" | "done";
  /** O run foi cancelado pelo usuário (processo morto ou órfão limpo). */
  cancelled?: boolean;
  task: string;
  /** Sessão do provider; com ela a conversa deste run pode continuar. */
  sessionId?: string;
  /** Id do run que este continua (a mesma conversa, uma mensagem depois). */
  continues?: string;
  /** Onde o run executou: a retomada precisa ser no mesmo diretório. */
  cwd?: string;
  startedAt: string;
  /** Último sinal de vida: regravado a cada progresso do provider (o "heartbeat" do run). */
  updatedAt?: string;
  durationMs: number;
  exitCode: number;
  costUsd?: number;
  tokensUsed?: number;
  /** Thinking do agente neste run (parcial enquanto roda, completo no fim), quando o provider expõe. */
  thinking?: string;
  /** A última ferramenta usada pelo agente neste run — o que ele está fazendo agora. */
  activity?: string;
  cpuMs?: number;
  peakMemMb?: number;
  output: string;
}
