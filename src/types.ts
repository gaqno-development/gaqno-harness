import type { TranscriptEvent } from "./transcript.js";
import type { Verdict } from "./verdict.js";

/** Tipos centrais do harness. Um Provider executa um prompt; um Agent declara quem executa e com que papel. */

/** Quanto uma etapa pode durar antes de o harness encerrar o agente. */
export const STEP_TIMEOUT_MS = 30 * 60_000;
/** O código de saída de quem foi cortado pelo prazo: o agente interrompido pode sair com 0 sem ter concluído. */
export const TIMED_OUT_EXIT = 124;

/** Um processo identificado de verdade: o PID e o instante em que nasceu (o número sozinho é reaproveitado). */
export interface ProcessRef {
  pid: number;
  start: string;
}

/** Quanto do limite do plano já foi usado, como o próprio provider informou. */
export interface PlanLimits {
  /** Quando foi medido (ms). */
  at: number;
  /** `used` de 0 a 1; `resetsAt` em ms. */
  windows: { id: "five_hour" | "seven_day"; used: number; resetsAt: number }[];
}

export interface ProviderRunInput {
  prompt: string;
  model?: string;
  effort?: string;
  cwd: string;
  /** Diretórios de plugins do Claude Code a carregar nesta sessão (--plugin-dir). */
  pluginDirs?: string[];
  /** Acesso MCP do agente: o comando que um CLI sobe, ou o portão aberto aqui para quem é só API. */
  mcp?: import("./mcp.js").McpAccess;
  timeoutMs?: number;
  /** Progresso ao vivo: o provider chama com o texto/thinking/atividade parciais conforme o stream chega. */
  onProgress?: (partial: { text?: string; thinking?: string; activity?: string; sessionId?: string; limits?: PlanLimits }) => void | Promise<void>;
  /** Eventos da transcrição conforme o stream chega (provider sem stream não chama). */
  onEvents?: (events: TranscriptEvent[]) => void;
  /** Sessão do provider a retomar: o prompt vira a próxima mensagem dela. Só vale com `resumable`. */
  resume?: string;
  /** O provider registra aqui como encerrar o trabalho (e o processo, quando há um): é o que permite cancelar o run. */
  onChild?: (kill: () => void, child?: ProcessRef) => void;
  /** Assumiu o trabalho de um agente configurado para outro provider: precisa do acesso à pasta que ele teria. */
  takeover?: boolean;
  /** Canal vivo com a TUI (permissões e mensagens). Só existe quando há tela neste processo para responder. */
  live?: import("./live.js").LiveContext;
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
  limits?: PlanLimits;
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
  /** Lê, edita arquivos e roda comandos na máquina; quem não tem isto só conversa. */
  handsOn?: boolean;
  /** Checagem barata de disponibilidade (binário no PATH ou chave no ambiente). */
  available(): Promise<{ ok: boolean; detail: string }>;
  run(input: ProviderRunInput): Promise<ProviderRunResult>;
}

export interface AgentDef {
  name: string;
  provider: string;
  model?: string;
  /** Quanto o modelo raciocina antes de responder (`effort` no frontmatter). */
  effort?: string;
  skills: string[];
  /** Plugins do Claude Code que o agente pede (nomes ou nome@marketplace); valem pro provider claude-code. */
  plugins?: string[];
  /** Servidores MCP liberados: `servidor` (só leitura) ou `servidor/ferramenta`. */
  mcp?: string[];
  /** O agente só lê (`escreve: nao` no frontmatter): pode dividir a pasta com outros que só leem. */
  readOnly?: boolean;
  /** Corpo do arquivo do agente: o prompt do papel. */
  prompt: string;
  file: string;
}

export interface RunRecord {
  id: string;
  agent: string;
  provider: string;
  model?: string;
  effort?: string;
  mode: "run" | "dispatch" | "improve";
  /** Chave do épico no tracker (ex.: GAQ-123) quando o run nasce de um despacho de épico. */
  epic?: string;
  /** O card (filha do épico) em que o run trabalha. */
  card?: string;
  /** "running" enquanto o provedor executa (record gravado no início e regravado no fim); ausente = done (records antigos). Leia pelo `runOutcome`. */
  status?: "running" | "done" | "cancelled";
  /** O run foi cancelado pelo usuário. Nos records antigos é a única marca, com status "done". */
  cancelled?: boolean;
  /** O processo do harness dono do run, e quando ele nasceu. */
  pid?: number;
  pidStart?: string;
  /** O processo do agente, quando o provider roda um. */
  child?: ProcessRef;
  /** Calculado na leitura, nunca gravado: o run está em running e o processo dono morreu. */
  orphan?: boolean;
  task: string;
  /** Sessão do provider; com ela a conversa deste run pode continuar. */
  sessionId?: string;
  /** Parou porque o harness fechou, não porque a pessoa cancelou: volta quando ele abrir. */
  interrupted?: boolean;
  /** O harness que assumiu a retomada, para duas janelas não retomarem o mesmo run. */
  resumer?: { pid: number; start: string };
  /** Não concluiu e vai ser retomado sozinho em `at` (ms). */
  retry?: { at: number; n: number; max: number };
  /** Rodou no lugar do provider do agente, que estava sem cota. */
  takeover?: boolean;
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
  /** Só na leitura: o custo da conversa inteira até este run, como está no arquivo. */
  sessionCostUsd?: number;
  tokensUsed?: number;
  /** Uso do plano medido durante o run. */
  limits?: PlanLimits;
  /** Thinking do agente neste run (parcial enquanto roda, completo no fim), quando o provider expõe. */
  thinking?: string;
  /** A última ferramenta usada pelo agente neste run — o que ele está fazendo agora. */
  activity?: string;
  cpuMs?: number;
  peakMemMb?: number;
  output: string;
  /** O parecer declarado na resposta final; gravado quando o run fecha. Ausente nos records antigos. */
  verdict?: Verdict;
  /** A entrega em uma linha. Ausente nos records antigos. */
  summary?: string;
}

export type RunOutcome = "running" | "ok" | "failed" | "cancelled";

/** O desfecho do run. Cancelado não é falha nem entrega, seja qual for o exit code do agente interrompido. */
export function runOutcome(r: RunRecord): RunOutcome {
  if (r.status === "running") return "running";
  if (r.status === "cancelled" || r.cancelled) return "cancelled";
  return r.exitCode === 0 ? "ok" : "failed";
}
