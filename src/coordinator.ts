import { runOutcome, type RunRecord } from "./types.js";

/** O agente que responde por um épico: recebe a ordem do Maestro, monta o time e presta contas. */
export const COORDINATOR = "coordenador";

/** Quantas vezes o coordenador decide por ordem recebida, antes de devolver a palavra. */
export const DEFAULT_COORDINATOR_TURNS = 8;

export interface CoordinatorDeps {
  maxTurns: number;
  /** Uma rodada do coordenador. `root` retoma a conversa dele; sem ela, começa outra com o retrato do épico e devolve a raiz dela. */
  turn: (epic: string, message: string, root: string | undefined, onStart: () => void) => Promise<{ record: RunRecord; raw: string; root?: string }>;
  /** Executa os despachos da resposta; devolve só os recusados, com o motivo. */
  plan: (epic: string, raw: string) => Promise<string[]>;
  /** Ainda há gente do épico trabalhando ou esperando vez. */
  active: (epic: string) => boolean;
  /** O relatório que sobe para o Maestro. */
  report: (record: RunRecord) => void;
  /** Chegou notícia, ou alguém a leu. */
  onChange?: () => void;
}

interface Desk {
  inbox: string[];
  busy: boolean;
  left: number;
  root?: string;
  last?: RunRecord;
  /** Quem deu a ordem ainda não teve resposta. */
  owes: boolean;
  starts: { ok: () => void; no: (err: Error) => void }[];
}

/**
 * Um coordenador por épico, cada um com a própria conversa. O time
 * responde a ele; ao Maestro só chega o relatório, quando não há mais
 * ninguém trabalhando no épico ou quando o limite de rodadas acaba.
 */
export class Coordinators {
  private readonly desks = new Map<string, Desk>();
  private readonly work = new Set<Promise<void>>();

  constructor(private readonly deps: CoordinatorDeps) {}

  /** Uma ordem (do Maestro ou do usuário): renova o limite. Resolve quando ele começa, ou já, se estiver ocupado (ela é a próxima). */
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

  /** Assume um épico cujo time voltou depois de o harness reabrir: a próxima notícia cai na conversa que já existia. */
  adopt(epic: string, root: string): void {
    const desk = this.desk(epic);
    desk.root ??= root;
    desk.owes = true;
  }

  /** Notícia do time. Entrega comum espera o resto do time acabar, para decidir uma vez só; problema acorda na hora. */
  news(epic: string, message: string, urgent: boolean): void {
    const desk = this.desk(epic);
    desk.inbox.push(message);
    this.deps.onChange?.();
    if (!desk.busy && (urgent || !this.deps.active(epic))) this.wake(epic, desk);
  }

  /** Recado que não acorda ninguém: só entra se ele, ou o time dele, está trabalhando e vai ler. */
  nudge(epic: string, message: string): boolean {
    const desk = this.desks.get(epic);
    if (!desk || (!desk.busy && !this.deps.active(epic))) return false;
    this.news(epic, message, false);
    return true;
  }

  /** As notícias que cada coordenador ainda não leu. */
  unread(): { epic: string; news: string[] }[] {
    return [...this.desks].filter(([, d]) => d.inbox.length).map(([epic, d]) => ({ epic, news: [...d.inbox] }));
  }

  /** Este épico tem coordenador nesta sessão. */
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
      // Chegou notícia no instante em que ele fechava a rodada.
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
          this.deps.onChange?.(); // só agora a mensagem está gravada na conversa dele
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
        if (waiting.length) desk.owes = false; // quem deu a ordem recebe o erro direto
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
