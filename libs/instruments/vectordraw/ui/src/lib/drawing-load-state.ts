/** A document plus the objects snapshot it shows: what a failed load reverts to. */
export interface DrawingLoadTarget<D> {
  base: D;
  snapshot: string;
}

export type DrawingLoadFailure<D> =
  | { kind: 'stale' }                                  // superseded by a newer load: do nothing
  | { kind: 'rethrow' }                                // nothing committed yet (first load): let the caller fail
  | { kind: 'revert'; target: DrawingLoadTarget<D> };  // put this document back

/**
 * Load sequencing of DrawingCanvas, free of Fabric so it can be unit-tested. DrawingCanvas performs the Fabric side
 * effects; this class decides which load is current, whether undo/redo/flush/emit may run, and what a failed load
 * reverts to.
 *
 * The revert target (`committed`) is the document shown before a load sequence started — the last successfully
 * loaded or reverted document including the user's later edits. A load that starts while another is still in flight
 * keeps that target: the canvas is half-loaded then, and a superseded load must never become the revert target.
 */
export class DrawingLoadState<D> {
  private seq = 0;
  private busy = false;
  private target?: DrawingLoadTarget<D>;

  /** @param pending the debounced change of the old document; dropped when a load starts. */
  public constructor(private readonly pending: { cancel(): void }) {}

  /** True from `begin()` until the current load succeeded, was reverted or abandoned. */
  public get loading(): boolean {
    return this.busy;
  }

  /** Undo/redo, flush, change emits and markSaved may run only when idle (mid-load the canvas is half old, half new). */
  public get idle(): boolean {
    return !this.busy;
  }

  public get committed(): DrawingLoadTarget<D> | undefined {
    return this.target;
  }

  /**
   * Starts a load and returns its sequence number. `current` reads the document shown now; it is only called when no
   * other load is in flight (otherwise the canvas holds a partial document and the existing target is kept).
   */
  public begin(current: () => DrawingLoadTarget<D> | undefined): number {
    this.pending.cancel();
    if (!this.busy) this.target = current() ?? this.target;
    this.busy = true;
    return ++this.seq;
  }

  public isCurrent(seq: number): boolean {
    return seq === this.seq;
  }

  /** The load `seq` finished; commits `loaded` when it is still current. False = superseded, ignore the result. */
  public succeed(seq: number, loaded: DrawingLoadTarget<D>): boolean {
    if (!this.isCurrent(seq)) return false;
    this.target = loaded;
    this.busy = false;
    return true;
  }

  /** The load `seq` threw. Loading stays on while the caller reverts; call `reverted()` / `abandon()` afterwards. */
  public fail(seq: number): DrawingLoadFailure<D> {
    if (!this.isCurrent(seq)) return { kind: 'stale' };
    if (!this.target) return { kind: 'rethrow' };
    return { kind: 'revert', target: this.target };
  }

  /** The revert after `fail(seq)` is done. False = a newer load started meanwhile, ignore the result. */
  public reverted(seq: number): boolean {
    if (!this.isCurrent(seq)) return false;
    this.busy = false;
    return true;
  }

  /** Ends the current load without committing (aborted, failed first load, failed revert). */
  public abandon(seq: number): void {
    if (this.isCurrent(seq)) this.busy = false;
  }
}
