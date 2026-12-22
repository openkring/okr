/**
 * Debounce of DrawingCanvas.drawingChange. A pending change can be flushed synchronously
 * (`flush()`), so the consumer can save before closing instead of losing the last 3 s of work.
 */
export class DrawingChangeDebouncer {
  private timer?: ReturnType<typeof setTimeout>;

  public constructor(private readonly delayMs: number, private readonly emit: () => void) {}

  public get pending(): boolean {
    return this.timer !== undefined;
  }

  /** (Re)starts the delay; `emit` runs once after the last call. */
  public schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.emit();
    }, this.delayMs);
  }

  /** Emits now if a change is pending; true when it did. */
  public flush(): boolean {
    if (this.timer === undefined) return false;
    this.cancel();
    this.emit();
    return true;
  }

  /** Drops a pending change without emitting. */
  public cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
