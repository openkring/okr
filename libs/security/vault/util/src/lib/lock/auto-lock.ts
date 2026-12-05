/** Spec 1.196 §5.6: auto-lock after 10 min of inactivity by default (settable 1–60), and when hidden > 1 min. */
export const VAULT_AUTO_LOCK_DEFAULT_MINUTES = 10;
export const VAULT_AUTO_LOCK_MIN_MINUTES = 1;
export const VAULT_AUTO_LOCK_MAX_MINUTES = 60;
export const VAULT_HIDDEN_LOCK_MS = 60_000;
/** Copied secrets are cleared from the clipboard after this long (§5.6). */
export const VAULT_CLIPBOARD_CLEAR_MS = 90_000;

/** Whole minutes within 1 … 60; anything not a number falls back to the default. */
export function clampAutoLockMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) return VAULT_AUTO_LOCK_DEFAULT_MINUTES;
  return Math.min(VAULT_AUTO_LOCK_MAX_MINUTES, Math.max(VAULT_AUTO_LOCK_MIN_MINUTES, Math.round(minutes)));
}

/** A stored or typed auto-lock setting: a whole number of minutes, 1 … 60. */
export function isAutoLockMinutes(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= VAULT_AUTO_LOCK_MIN_MINUTES && n <= VAULT_AUTO_LOCK_MAX_MINUTES;
}

/** The minutes in force: this device's setting wins over the account's, then the default; always within 1 … 60. */
export function effectiveAutoLockMinutes(a: { device?: number; account?: number }): number {
  return clampAutoLockMinutes(a.device ?? a.account ?? VAULT_AUTO_LOCK_DEFAULT_MINUTES);
}

export interface AutoLockOptions {
  idleMs: number;
  hiddenMs: number;
  onLock: () => void;
  /** clock, injectable for tests; defaults to Date.now */
  now?: () => number;
}

export interface AutoLock {
  /** user activity: restarts the idle period */
  touch(): void;
  /** the page went to the background */
  hidden(): void;
  /** the page came back: locks when it was hidden too long or the idle time ran out meanwhile */
  visible(): void;
  /** stops every timer; onLock is never called afterwards */
  dispose(): void;
}

/**
 * Idle / hidden timer of the unlocked vault. `onLock` fires at most once. A background tab throttles
 * timers, so `visible()` re-checks both deadlines against the clock instead of trusting the timer.
 */
export function createAutoLock(o: AutoLockOptions): AutoLock {
  const now = o.now ?? (() => Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastActivity = now();
  let hiddenAt: number | undefined;
  let done = false;

  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const lock = () => {
    if (done) return;
    done = true;
    clear();
    o.onLock();
  };
  const arm = () => {
    clear();
    if (done) return;
    lastActivity = now();
    timer = setTimeout(lock, o.idleMs);
  };

  arm();
  return {
    touch: () => {
      if (!done && hiddenAt === undefined) arm();
    },
    hidden: () => {
      if (!done && hiddenAt === undefined) hiddenAt = now();
    },
    visible: () => {
      if (done) return;
      const t = now();
      const wasHidden = hiddenAt;
      hiddenAt = undefined;
      if ((wasHidden !== undefined && t - wasHidden > o.hiddenMs) || t - lastActivity >= o.idleMs) {
        lock();
        return;
      }
      arm();
    },
    dispose: () => {
      done = true;
      clear();
    },
  };
}
