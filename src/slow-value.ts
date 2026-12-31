/**
 * Um valor lento (rede, processo) para a tela, que se redesenha a cada
 * segundo e não pode esperar por ele: devolve o último lido na hora e
 * atualiza em segundo plano, uma leitura por vez.
 */
export class SlowValue<T> {
  value?: T;
  /** Quando `value` foi lido. */
  at = 0;
  error?: string;
  private triedAt = 0;
  private reading?: Promise<void>;

  constructor(private readonly read: () => Promise<T>, private readonly ttlMs: number) {}

  get loading(): boolean {
    return Boolean(this.reading);
  }

  /** O último valor, já pedindo outro se este venceu. */
  peek(now = Date.now()): T | undefined {
    if (now - this.triedAt > this.ttlMs) void this.refresh();
    return this.value;
  }

  /** Espera a leitura em curso, ou começa uma. Falha fica em `error`, com o valor anterior preservado. */
  refresh(): Promise<void> {
    return (this.reading ??= (async () => this.read())()
      .then((value) => void Object.assign(this, { value, at: Date.now(), error: undefined }), (err: Error) => void (this.error = err.message))
      .finally(() => {
        this.triedAt = Date.now();
        this.reading = undefined;
      }));
  }
}
