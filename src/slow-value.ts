export class SlowValue<T> {
  value?: T;
  at = 0;
  error?: string;
  private triedAt = 0;
  private reading?: Promise<void>;

  constructor(private readonly read: () => Promise<T>, private readonly ttlMs: number) {}

  get loading(): boolean {
    return Boolean(this.reading);
  }

  peek(now = Date.now()): T | undefined {
    if (now - this.triedAt > this.ttlMs) void this.refresh();
    return this.value;
  }

  refresh(): Promise<void> {
    return (this.reading ??= (async () => this.read())()
      .then((value) => void Object.assign(this, { value, at: Date.now(), error: undefined }), (err: Error) => void (this.error = err.message))
      .finally(() => {
        this.triedAt = Date.now();
        this.reading = undefined;
      }));
  }
}
