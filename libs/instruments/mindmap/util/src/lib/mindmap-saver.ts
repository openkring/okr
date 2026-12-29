const RETRY_DELAYS_MS: readonly number[] = [5_000, 10_000, 20_000, 40_000, 60_000];

/**
 * Collects quick changes into one save. `touch()` after every change; the save runs `delayMs` later, `flush()` starts it
 * now (leaving the page). A save does not wait for the one before: without network a Firestore write only settles once
 * the connection is back, but it is queued on the device in order as soon as it is started. A failed save stays pending
 * and is tried again a few times, later and later; after that the next change or flush tries again.
 */
export class MindmapSaver {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private isDirty = false;
  private running = 0;
  private failures = 0;

  /**
   * @param save writes the current state and answers whether that worked
   * @param onSettled called when nothing is pending any more
   * @param onFailed called at the first failure, not again for its retries
   */
  public constructor(
    private readonly save: () => Promise<boolean>,
    private readonly delayMs = 1000,
    private readonly onSettled: () => void = () => undefined,
    private readonly onFailed: () => void = () => undefined,
  ) {}

  /** There are changes the database has not confirmed yet. */
  public get pending(): boolean {
    return this.isDirty || this.running > 0;
  }

  public touch(): void {
    this.isDirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delayMs);
  }

  public async flush(): Promise<void> {
    clearTimeout(this.timer);
    if (!this.isDirty) return;
    this.isDirty = false;
    this.running++;
    let isSaved = false;
    try {
      isSaved = await this.save();
    } catch {
      isSaved = false;
    }
    this.running--;
    if (isSaved) this.failures = 0;
    else this.retry();
    if (!this.pending) this.onSettled();
  }

  private retry(): void {
    const isWaiting = this.isDirty; // a change made meanwhile has started its own timer
    this.isDirty = true;
    if (this.failures === 0) this.onFailed();
    const delay = RETRY_DELAYS_MS[this.failures++];
    if (!isWaiting && delay !== undefined) this.timer = setTimeout(() => void this.flush(), delay);
  }
}
