// Client side of the activity audit (spec 1.228 §4.4): exports, prints, deletes and failed vault unlocks are
// reported to the `logActivity` callable. This file only holds the registry — the app registers the auditor
// (the callable wiring) at start, so this lib never depends on firebase.
//
// Fire-and-forget: nothing here throws, blocks or changes the user's action. Before an auditor is set every
// report is dropped.

/** What a download helper knows about the export it saves. */
export interface ExportAudit {
  feature: string;
  pii: boolean;
  rows?: number;
}

/** One activity as the client reports it; the server adds uid, IP and tenant context. */
export interface AuditActivity {
  type: 'export' | 'print' | 'delete' | 'vaultUnlockFailed';
  kind?: string;
  feature?: string;
  pii?: boolean;
  rows?: number;
  route?: string;
  collection?: string;
  count?: number;
}

let auditor: ((a: AuditActivity) => void) | undefined;

/** Registers (or with `undefined` removes) the function that sends activities to the server. */
export function setActivityAuditor(fn: ((a: AuditActivity) => void) | undefined): void {
  auditor = fn;
}

/** Reports one activity. A no-op until an auditor is set; never throws. */
export function auditActivity(a: AuditActivity): void {
  try {
    auditor?.(a);
  } catch {
    // reporting must never change the user's action
  }
}

/** Route segments whose pages show personal data (spec 1.228 §4.4). */
export const PII_ROUTE_SEGMENTS: readonly string[] = [
  'person', 'address', 'membership', 'memberfees', 'member-fees', 'personalrel',
  'course', 'reports', 'journal', 'bill', 'invoice', 'billing',
];

/** True when any segment of the path equals one of PII_ROUTE_SEGMENTS. */
export function isPiiRoute(path: string): boolean {
  return path.split(/[/?#]/).some(segment => PII_ROUTE_SEGMENTS.includes(segment));
}

function currentPath(): string {
  try {
    return typeof location === 'undefined' ? '' : location.pathname;
  } catch {
    return '';
  }
}

/**
 * Reports an export. Without an audit the feature is `unknown` and the PII flag follows the current route;
 * the audit's own row count wins over the counted rows.
 */
export function auditExport(kind: string, audit: ExportAudit | undefined, rows: number): void {
  auditActivity({
    type: 'export',
    kind,
    feature: audit?.feature ?? 'unknown',
    pii: audit?.pii ?? isPiiRoute(currentPath()),
    rows: audit?.rows ?? rows,
  });
}

/**
 * Collects deletes per collection and flushes them as one call per collection, `ms` after the first add
 * or at once when `max` deletes are buffered. A flush that throws is swallowed.
 */
export function createDeleteBuffer(
  flush: (collection: string, count: number) => void,
  ms = 10_000,
  max = 50,
): { add(collection: string): void; flushNow(): void } {
  const counts = new Map<string, number>();
  let total = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flushNow = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const entries = [...counts];
    counts.clear();
    total = 0;
    for (const [collection, count] of entries) {
      try {
        flush(collection, count);
      } catch {
        // reporting must never change the user's action
      }
    }
  };

  const add = (collection: string): void => {
    counts.set(collection, (counts.get(collection) ?? 0) + 1);
    total++;
    if (total >= max) flushNow();
    else timer ??= setTimeout(flushNow, ms);
  };

  return { add, flushNow };
}

const deleteBuffer = createDeleteBuffer((collection, count) => auditActivity({ type: 'delete', collection, count }));

/** Records one successful delete; deletes are reported in batches (see createDeleteBuffer). Never throws. */
export function auditDelete(collection: string): void {
  try {
    deleteBuffer.add(collection);
  } catch {
    // reporting must never change the user's action
  }
}

/** Reports the buffered deletes now (e.g. on `pagehide`). */
export function flushAuditDeletes(): void {
  deleteBuffer.flushNow();
}
