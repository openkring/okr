/** Undo steps the drawing editor keeps (spec 1.239 §7.2). */
export const DRAWING_HISTORY_CAP = 50;

/**
 * Linear undo/redo stack of snapshots (pure, no Angular, no Fabric).
 * The first pushed snapshot is the loaded state; every later push is the state after a change.
 * `undo()` / `redo()` return the snapshot to restore, or `undefined` when there is nothing to go to.
 */
export class DrawingHistory<T = string> {
  private stack: T[] = [];
  private index = -1;

  public constructor(private readonly cap = DRAWING_HISTORY_CAP) {}

  /** Records a new state. Drops the redo branch; an equal-to-current snapshot is ignored. */
  public push(snapshot: T): void {
    if (this.index >= 0 && this.stack[this.index] === snapshot) return;
    this.stack = this.stack.slice(0, this.index + 1);
    this.stack.push(snapshot);
    if (this.stack.length > this.cap) this.stack = this.stack.slice(this.stack.length - this.cap);
    this.index = this.stack.length - 1;
  }

  public undo(): T | undefined {
    if (!this.canUndo()) return undefined;
    this.index--;
    return this.stack[this.index];
  }

  public redo(): T | undefined {
    if (!this.canRedo()) return undefined;
    this.index++;
    return this.stack[this.index];
  }

  public canUndo(): boolean {
    return this.index > 0;
  }

  public canRedo(): boolean {
    return this.index >= 0 && this.index < this.stack.length - 1;
  }

  public current(): T | undefined {
    return this.index >= 0 ? this.stack[this.index] : undefined;
  }

  public size(): number {
    return this.stack.length;
  }

  /** Starts over, e.g. after loading another drawing. */
  public reset(initial?: T): void {
    this.stack = initial === undefined ? [] : [initial];
    this.index = this.stack.length - 1;
  }
}
