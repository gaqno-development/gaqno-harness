import { emitKeypressEvents } from "node:readline";
import { CONNECTIONS } from "../../connections/catalog.js";
import type { Connection, Step, Terminal } from "../../connections/types.js";
import { normalizeKey } from "../state.js";
import { applyConnectKey, essentialRows, initialConnectState, isBusy, selectedRow, updateRow, withTools, type ConnectRow, type ConnectState, type Intent } from "./state.js";
import { ProcessTerminal } from "./terminal.js";
import { renderConnect } from "./view.js";

const ENTER_SCREEN = "\x1b[?1049h\x1b[?25l\x1b[?7l";
const LEAVE_SCREEN = "\x1b[?7h\x1b[?25h\x1b[?1049l";
const FRAME_MS = 90;

export type Destination = "panel" | "exit";

export interface ToolCatalog {
  add: Step;
  list(): Promise<Connection[]>;
}

interface ConnectOptions {
  insidePanel?: boolean;
  connections?: Connection[];
  tools?: ToolCatalog;
  terminal?: Terminal;
}

class ConnectApp {
  private state: ConnectState;
  private frame = 0;
  private timer?: NodeJS.Timeout;
  private finish: (to: Destination) => void = () => {};

  constructor(
    private readonly insidePanel: boolean,
    connections: Connection[],
    private readonly terminal: Terminal,
    private readonly tools?: ToolCatalog,
  ) {
    this.state = { ...initialConnectState(connections), add: tools?.add };
  }

  async run(): Promise<Destination> {
    const left = new Promise<Destination>((resolve) => (this.finish = resolve));
    emitKeypressEvents(process.stdin);
    this.open();
    this.refresh();
    const destination = await left;
    this.close();
    return destination;
  }

  private open(): void {
    process.stdout.write(ENTER_SCREEN);
    process.stdin.setRawMode?.(true);
    process.stdin.resume().on("keypress", this.onKey);
    process.stdout.on("resize", this.draw);
    this.timer = setInterval(() => isBusy(this.state) && this.draw(), FRAME_MS);
    this.draw();
  }

  private close(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    process.stdout.off("resize", this.draw);
    process.stdin.off("keypress", this.onKey).pause();
    process.stdin.setRawMode?.(false);
    process.stdout.write(LEAVE_SCREEN);
  }

  private readonly draw = (): void => {
    const size = { width: process.stdout.columns || 100, height: process.stdout.rows || 30 };
    const screen = renderConnect(this.state, this.frame++, size, this.insidePanel);
    process.stdout.write(`\x1b[H${screen.split("\n").join("\x1b[K\n")}\x1b[K\x1b[J`);
  };

  private update(state: ConnectState): void {
    this.state = state;
    if (this.timer) this.draw();
  }

  private readonly onKey = (sequence: string | undefined, key: { sequence?: string; name?: string; ctrl?: boolean } = {}): void => {
    const { state, intent } = applyConnectKey(this.state, normalizeKey(key.sequence ?? sequence ?? "", key));
    this.update(state);
    if (intent) this.fulfil(intent);
  };

  private fulfil(intent: Intent): void {
    const row = selectedRow(this.state);
    if (intent.type === "step") void this.takeStep(intent.step, intent.step === this.state.add ? undefined : row.connection);
    if (intent.type === "test") void this.test(row);
    if (intent.type === "refresh") this.refresh();
    if (intent.type === "panel") this.finish("panel");
    if (intent.type === "leave") this.finish("exit");
    if (intent.type === "quit") {
      this.close();
      process.kill(process.pid, "SIGINT");
    }
  }

  private refresh(): void {
    for (const { connection } of essentialRows(this.state)) void this.check(connection);
    void this.loadTools(true);
  }

  private async loadTools(checkKnown = false): Promise<void> {
    if (!this.tools) return;
    const known = new Set(checkKnown ? [] : this.state.rows.filter((row) => row.health).map((row) => row.connection.id));
    try {
      const tools = await this.tools.list();
      this.update(withTools(this.state, tools));
      for (const connection of tools) if (!known.has(connection.id)) void this.check(connection);
    } catch (err) {
      this.update({ ...this.state, error: (err as Error).message });
    }
  }

  private async check(connection: Connection): Promise<void> {
    this.update(updateRow(this.state, connection.id, { health: undefined, test: undefined }));
    const health = await connection.check().catch((err: Error) => ({ state: "offline" as const, detail: err.message }));
    this.update(updateRow(this.state, connection.id, { health }));
  }

  private async takeStep(step: Step, connection?: Connection): Promise<void> {
    this.close();
    this.terminal.say(`\n${connection ? `${connection.label}: ` : ""}${step.label}\n`);
    const error = await step.run(this.terminal).then(() => undefined, (err: Error) => err.message);
    if (error) await this.terminal.ask(`\n✗ ${error}\nEnter volta para as conexões.`);
    this.open();
    this.update({ ...this.state, error });
    await this.loadTools();
    if (connection && this.state.rows.some((row) => row.connection.id === connection.id)) await this.check(connection);
  }

  private async test({ connection }: ConnectRow): Promise<void> {
    if (!connection.test) return;
    this.update(updateRow(this.state, connection.id, { test: { state: "running", detail: "" } }));
    const test = await connection.test().then((detail) => ({ state: "ok" as const, detail }), (err: Error) => ({ state: "failed" as const, detail: err.message }));
    this.update(updateRow(this.state, connection.id, { test }));
  }
}

export const runConnect = ({ insidePanel = false, connections = CONNECTIONS, tools, terminal = new ProcessTerminal() }: ConnectOptions = {}): Promise<Destination> => new ConnectApp(insidePanel, connections, terminal, tools).run();
