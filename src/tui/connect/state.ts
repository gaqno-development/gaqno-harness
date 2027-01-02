import { isUsable, type Connection, type Health, type Step } from "../../connections/types.js";

/** O teste de resposta de uma conexão. */
export interface TestStatus {
  state: "running" | "ok" | "failed";
  detail: string;
}

export interface ConnectRow {
  connection: Connection;
  /** Ausente enquanto a verificação corre. */
  health?: Health;
  test?: TestStatus;
}

export interface ConnectState {
  rows: ConnectRow[];
  selected: number;
  /** A pessoa já escolheu uma linha: a seleção não anda mais sozinha. */
  moved: boolean;
  /** O resultado do último passo que não deu certo. */
  error?: string;
}

/** O que a pessoa pediu, sem dizer como se faz. */
export type Intent = { type: "step"; step: Step } | { type: "test" } | { type: "refresh" } | { type: "panel" } | { type: "leave" } | { type: "quit" };

export const initialConnectState = (connections: Connection[]): ConnectState => ({ rows: connections.map((connection) => ({ connection })), selected: 0, moved: false });

export const selectedRow = (state: ConnectState): ConnectRow => state.rows[state.selected];
export const isBusy = (state: ConnectState): boolean => state.rows.some((row) => !row.health || row.test?.state === "running");
export const nextStepOf = ({ connection, health }: ConnectRow): Step | undefined => health && connection.nextStep(health);
export const configureOf = ({ connection, health }: ConnectRow): Step | undefined => (health?.state === "ok" ? connection.configure : undefined);
export const removalOf = ({ connection, health }: ConnectRow): Step | undefined => (health?.linked ? connection.remove : undefined);
export const canTest = ({ connection, health, test }: ConnectRow): boolean => Boolean(connection.test) && isUsable(health) && test?.state !== "running";

export function updateRow(state: ConnectState, id: string, change: Partial<Omit<ConnectRow, "connection">>): ConnectState {
  return focusFirstPending({ ...state, rows: state.rows.map((row) => (row.connection.id === id ? { ...row, ...change } : row)) });
}

/** Com tudo verificado, o cursor espera na primeira pendência que tem solução aqui. */
function focusFirstPending(state: ConnectState): ConnectState {
  if (state.moved || state.rows.some((row) => !row.health)) return state;
  const pending = state.rows.findIndex((row) => !isUsable(row.health) && nextStepOf(row));
  return pending < 0 ? state : { ...state, selected: pending };
}

function move(state: ConnectState, by: number): ConnectState {
  const selected = Math.max(0, Math.min(state.rows.length - 1, state.selected + by));
  return { ...state, selected, moved: true, error: undefined };
}

/** Enter faz o que falta; sem nada faltando, testa. */
function primaryIntent(row: ConnectRow): Intent | undefined {
  const step = nextStepOf(row);
  if (step) return { type: "step", step };
  return canTest(row) ? { type: "test" } : undefined;
}

const stepIntent = (step: Step | undefined): Intent | undefined => step && { type: "step", step };

const KEYS: Record<string, (state: ConnectState) => { state: ConnectState; intent?: Intent }> = {
  "\u001b[A": (state) => ({ state: move(state, -1) }),
  "\u001b[B": (state) => ({ state: move(state, 1) }),
  "\r": (state) => ({ state, intent: primaryIntent(selectedRow(state)) }),
  t: (state) => ({ state, intent: canTest(selectedRow(state)) ? { type: "test" } : undefined }),
  m: (state) => ({ state, intent: stepIntent(configureOf(selectedRow(state))) }),
  x: (state) => ({ state, intent: stepIntent(removalOf(selectedRow(state))) }),
  r: (state) => ({ state: { ...state, error: undefined }, intent: { type: "refresh" } }),
  p: (state) => ({ state, intent: { type: "panel" } }),
  "\u001b": (state) => ({ state, intent: { type: "leave" } }),
  "\u0003": (state) => ({ state, intent: { type: "quit" } }),
};
const ALIASES: Record<string, string> = { k: "\u001b[A", j: "\u001b[B", q: "\u001b" };

/** Redutor puro das teclas: devolve a tela seguinte e o que fazer fora dela. */
export function applyConnectKey(state: ConnectState, key: string): { state: ConnectState; intent?: Intent } {
  const result = KEYS[ALIASES[key] ?? key]?.(state) ?? { state };
  // Quem agiu numa linha continua nela para ver o resultado.
  return result.intent?.type === "step" || result.intent?.type === "test" ? { ...result, state: { ...result.state, moved: true } } : result;
}
