export type HealthState = "ok" | "unverified" | "install" | "outdated" | "login" | "setup" | "offline";

export interface Health {
  state: HealthState;
  detail: string;
  linked?: boolean;
}

export interface Validation {
  ok: boolean;
  detail: string;
  unreachable?: boolean;
}

export interface Terminal {
  say(text: string): void;
  ask(question: string): Promise<string>;
  askSecret(question: string): Promise<string>;
  confirm(question: string): Promise<boolean>;
  run(command: string, args: string[]): Promise<number>;
}

export interface Step {
  label: string;
  command?: string;
  run(terminal: Terminal): Promise<void>;
}

export type ConnectionGroup = "agent" | "model" | "board" | "pulls" | "rules" | "memory" | "tools" | "catalog";

export interface Connection {
  id: string;
  label: string;
  group: ConnectionGroup;
  check(): Promise<Health>;
  nextStep(health: Health): Step | undefined;
  configure?: Step;
  remove?: Step;
  share?: Step;
  test?(): Promise<string>;
}

export const isUsable = (health: Health | undefined): boolean => health?.state === "ok" || health?.state === "unverified";
