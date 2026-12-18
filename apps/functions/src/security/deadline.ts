// A fixed end for work that has no time limit of its own (Firestore reads, uploads).

/** The time given to a step is over. Its code is the one a callable answers with. */
export class DeadlineError extends Error {
  public readonly code = 'deadline-exceeded';
  public constructor() {
    super('out of time');
    this.name = 'DeadlineError';
  }
}

export function checkTime(untilMs: number): void {
  if (Date.now() >= untilMs) throw new DeadlineError();
}

/** The result of `work`, or a DeadlineError at `untilMs`; after that time `work` is not started. Work under way is not stopped, only no longer waited for. */
export async function within<T>(untilMs: number, work: () => Promise<T>): Promise<T> {
  checkTime(untilMs);
  if (!Number.isFinite(untilMs)) return work();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DeadlineError()), untilMs - Date.now()); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
