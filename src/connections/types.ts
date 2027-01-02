/** O que uma conexão pode estar: pronta, instalada sem conferir a conta, ou o que falta para usar. */
export type HealthState = "ok" | "unverified" | "install" | "outdated" | "login" | "setup" | "offline";

export interface Health {
  state: HealthState;
  detail: string;
  /** Há algo guardado que dá para remover, mesmo que não esteja funcionando. */
  linked?: boolean;
}

/** A resposta de um serviço às credenciais informadas. */
export interface Validation {
  ok: boolean;
  detail: string;
  /** O serviço não respondeu: nada se sabe da credencial. */
  unreachable?: boolean;
}

/** O terminal de verdade, emprestado a um passo que conversa com a pessoa ou roda um programa. */
export interface Terminal {
  say(text: string): void;
  ask(question: string): Promise<string>;
  /** Pergunta com eco mascarado. */
  askSecret(question: string): Promise<string>;
  confirm(question: string): Promise<boolean>;
  /** Roda herdando o terminal e devolve o código de saída. */
  run(command: string, args: string[]): Promise<number>;
}

/** Algo que a pessoa pode mandar fazer. Lançar um erro é dizer que não deu. */
export interface Step {
  label: string;
  /** O que vai rodar, para a tela mostrar antes. */
  command?: string;
  run(terminal: Terminal): Promise<void>;
}

export type ConnectionGroup = "agent" | "model" | "board" | "pulls" | "memory";

/** Uma conexão do harness. Um provedor novo entra no catálogo com isto, sem tocar na tela. */
export interface Connection {
  id: string;
  label: string;
  group: ConnectionGroup;
  check(): Promise<Health>;
  /** O que fazer a partir deste estado; ausente quando não há nada a fazer. */
  nextStep(health: Health): Step | undefined;
  /** Um ajuste opcional, disponível com a conexão já pronta. */
  configure?: Step;
  /** Esquece o que foi guardado desta conexão. */
  remove?: Step;
  /** Uma pergunta curta de verdade: conta conectada não garante que o modelo responde. */
  test?(): Promise<string>;
}

export const isUsable = (health: Health | undefined): boolean => health?.state === "ok" || health?.state === "unverified";
