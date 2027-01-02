import { runOutcome, type RunRecord } from "./types.js";

export const COORDINATOR = "coordenador";

export const DEFAULT_COORDINATOR_TURNS = 8;

export interface CoordinatorDeps {
  maxTurns: number;
  turn: (epic: string, message: string, root: string | undefined, onStart: () => void) => Promise<{ record: RunRecord; raw: string; root?: string }>;
  plan: (epic: string, raw: string) => Promise<string[]>;
  active: (epic: string) => boolean;
  report: (record: RunRecord) => void;
  onChange?: () => void;
}

interface Desk {
  inbox: string[];
  busy: boolean;
  left: number;
  root?: string;
  last?: RunRecord;
  owes: boolean;
  starts: { ok: () => void; no: (err: Error) => void }[];
}

export class Coordinators {
  private readonly desks = new Map<string, Desk>();
  private readonly work = new Set<Promise<void>>();

  constructor(private readonly deps: CoordinatorDeps) {}

  order(epic: string, message: string, root?: string): Promise<void> {
    const desk = this.desk(epic);
    desk.left = this.deps.maxTurns;
    desk.owes = true;
    if (!desk.busy) desk.root = root ?? (this.deps.active(epic) ? desk.root : undefined);
    desk.inbox.push(message);
    this.deps.onChange?.();
    if (desk.busy) return Promise.resolve();
    const started = new Promise<void>((ok, no) => desk.starts.push({ ok, no }));
    this.wake(epic, desk);
    return started;
  }

  adopt(epic: string, root: string): void {
    const desk = this.desk(epic);
    desk.root ??= root;
    desk.owes = true;
  }

  news(epic: string, message: string, urgent: boolean): void {
    const desk = this.desk(epic);
    desk.inbox.push(message);
    this.deps.onChange?.();
    if (!desk.busy && (urgent || !this.deps.active(epic))) this.wake(epic, desk);
  }

  nudge(epic: string, message: string): boolean {
    const desk = this.desks.get(epic);
    if (!desk || (!desk.busy && !this.deps.active(epic))) return false;
    this.news(epic, message, false);
    return true;
  }

  unread(): { epic: string; news: string[] }[] {
    return [...this.desks].filter(([, d]) => d.inbox.length).map(([epic, d]) => ({ epic, news: [...d.inbox] }));
  }

  leads(epic: string | undefined): boolean {
    return epic !== undefined && this.desks.has(epic);
  }

  async idle(): Promise<void> {
    await Promise.all(this.work);
  }

  get working(): number {
    return this.work.size;
  }

  private desk(epic: string): Desk {
    const desk = this.desks.get(epic) ?? { inbox: [], busy: false, left: this.deps.maxTurns, owes: false, starts: [] };
    this.desks.set(epic, desk);
    return desk;
  }

  private wake(epic: string, desk: Desk): void {
    desk.busy = true;
    const work: Promise<void> = this.run(epic, desk).finally(() => {
      desk.busy = false;
      for (const { ok } of desk.starts.splice(0)) ok();
      this.work.delete(work);
      if (desk.inbox.length) this.wake(epic, desk);
    });
    this.work.add(work);
  }

  private async run(epic: string, desk: Desk): Promise<void> {
    while (desk.inbox.length) {
      if (desk.left <= 0) {
        desk.inbox = [];
        this.answer(desk, `Parei depois de ${this.deps.maxTurns} rodadas neste épico, com notícia do time ainda por tratar. Para seguir, dê uma ordem nova.`);
        return;
      }
      desk.left--;
      const message = desk.inbox.splice(0).join("\n\n");
      try {
        const { record, raw, root } = await this.deps.turn(epic, message, desk.root, () => {
          this.deps.onChange?.();
          desk.starts.splice(0).forEach(({ ok }) => ok());
        });
        desk.root ??= root ?? record.id;
        desk.last = record;
        if (runOutcome(record) === "cancelled") {
          desk.inbox = [];
          desk.owes = false;
          return;
        }
        if (runOutcome(record) !== "ok") return this.answer(desk);
        const refused = await this.deps.plan(epic, raw);
        if (refused.length) desk.inbox.push(`[aviso automático do harness] Estes despachos não saíram. Corrija e emita de novo só eles, ou siga sem eles:\n${refused.join("\n")}`);
      } catch (err) {
        const waiting = desk.starts.splice(0);
        desk.inbox = [];
        if (waiting.length) desk.owes = false;
        waiting.forEach(({ no }) => no(err as Error));
        this.answer(desk, `O coordenador do ${epic} não respondeu: ${(err as Error).message}`);
        return;
      }
    }
    if (!this.deps.active(epic)) this.answer(desk);
  }

  private answer(desk: Desk, note?: string): void {
    if (!desk.owes || !desk.last) return;
    desk.owes = false;
    this.deps.report(note ? { ...desk.last, output: `${note}\n\n${desk.last.output}` } : desk.last);
  }
}
