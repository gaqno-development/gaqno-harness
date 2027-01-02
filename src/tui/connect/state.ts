import { isUsable, type Connection, type ConnectionGroup, type Health, type Step } from "../../connections/types.js";

export interface TestStatus {
  state: "running" | "ok" | "failed";
  detail: string;
}

export interface ConnectRow {
  connection: Connection;
  health?: Health;
  test?: TestStatus;
}

export interface ConnectState {
  rows: ConnectRow[];
  selected: number;
  moved: boolean;
  add?: Step;
  error?: string;
}

export type Intent = { type: "step"; step: Step } | { type: "test" } | { type: "refresh" } | { type: "panel" } | { type: "leave" } | { type: "quit" };

export const initialConnectState = (connections: Connection[]): ConnectState => ({ rows: connections.map((connection) => ({ connection })), selected: 0, moved: false });

export const selectedRow = (state: ConnectState): ConnectRow => state.rows[state.selected];
export const isBusy = (state: ConnectState): boolean => state.rows.some((row) => !row.health || row.test?.state === "running");
export const nextStepOf = ({ connection, health }: ConnectRow): Step | undefined => health && connection.nextStep(health);
export const configureOf = ({ connection, health }: ConnectRow): Step | undefined => (isUsable(health) ? connection.configure : undefined);
export const removalOf = ({ connection, health }: ConnectRow): Step | undefined => (health?.linked ? connection.remove : undefined);
export const shareOf = ({ connection, health }: ConnectRow): Step | undefined => (isUsable(health) ? connection.share : undefined);
export const canTest = ({ connection, health, test }: ConnectRow): boolean => Boolean(connection.test) && isUsable(health) && test?.state !== "running";

const OPTIONAL_GROUPS: ConnectionGroup[] = ["tools", "catalog"];
export const essentialRows = ({ rows }: ConnectState): ConnectRow[] => rows.filter(({ connection }) => !OPTIONAL_GROUPS.includes(connection.group));

export function withTools(state: ConnectState, tools: Connection[]): ConnectState {
  const known = new Map(state.rows.map((row) => [row.connection.id, row]));
  const rows = [...essentialRows(state), ...tools.map((connection) => ({ ...known.get(connection.id), connection }))];
  const at = rows.findIndex(({ connection }) => connection.id === selectedRow(state)?.connection.id);
  return { ...state, rows, selected: at < 0 ? Math.min(state.selected, rows.length - 1) : at };
}

export function updateRow(state: ConnectState, id: string, change: Partial<Omit<ConnectRow, "connection">>): ConnectState {
  return focusFirstPending({ ...state, rows: state.rows.map((row) => (row.connection.id === id ? { ...row, ...change } : row)) });
}

function focusFirstPending(state: ConnectState): ConnectState {
  if (state.moved || essentialRows(state).some((row) => !row.health)) return state;
  const pending = essentialRows(state).findIndex((row) => !isUsable(row.health) && nextStepOf(row));
  return pending < 0 ? state : { ...state, selected: pending };
}

function move(state: ConnectState, by: number): ConnectState {
  const selected = Math.max(0, Math.min(state.rows.length - 1, state.selected + by));
  return { ...state, selected, moved: true, error: undefined };
}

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
  a: (state) => ({ state, intent: stepIntent(shareOf(selectedRow(state))) }),
  n: (state) => ({ state, intent: stepIntent(state.add) }),
  r: (state) => ({ state: { ...state, error: undefined }, intent: { type: "refresh" } }),
  p: (state) => ({ state, intent: { type: "panel" } }),
  "\u001b": (state) => ({ state, intent: { type: "leave" } }),
  "\u0003": (state) => ({ state, intent: { type: "quit" } }),
};
const ALIASES: Record<string, string> = { k: "\u001b[A", j: "\u001b[B", q: "\u001b" };

export function applyConnectKey(state: ConnectState, key: string): { state: ConnectState; intent?: Intent } {
  const result = KEYS[ALIASES[key] ?? key]?.(state) ?? { state };
  return result.intent?.type === "step" || result.intent?.type === "test" ? { ...result, state: { ...result.state, moved: true } } : result;
}
