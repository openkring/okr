// The export/print decision (spec 1.228 §4.4, rules E1–E5 and T6), shared by the logActivity callable
// (client-reported exports and prints) and recordServerExport (exports built in functions).
import { evaluateExportRules } from '@okr/security-event-util';
import type { SecurityActivityModel, SecurityEventType } from '@okr/shared-models';
import { countSince } from './activity-check';
import type { ActorContext, Decision } from './activity-check';

const HOUR_MS = 60 * 60 * 1000;
const NINETY_DAYS_MS = 90 * 24 * HOUR_MS;
const MAX_NUMBER = 1_000_000;

/** Rules that turn an export or print into `exportAfterSuspicious`: E2, E3, T6. */
const SUSPICIOUS_EXPORT_RULES: readonly string[] = ['exportAfterSuspicious', 'exportForeign', 'impersonatedSensitive'];

/** The current export or print, as the rules see it. */
export interface ExportDecisionInput {
  /** the activity type, and the event type when no stronger rule fires */
  type: 'export' | 'print';
  /** `details.kind` (`csv`, `pdf`, `carddav`, …); a print passes `print` */
  kind: string;
  pii: boolean;
  rows: number;
  impersonated: boolean;
  /** E5: a CardDAV sync from an ASN or device not in the user's known networks */
  carddavNewNetwork: boolean;
  /**
   * The user's pii rows of this hour from an atomic counter, this export included (server exports). E1 takes
   * the larger of this and the sum over the loaded past activities, which a flood of other activities can cut.
   */
  hourRows?: number;
}

const amount = (v: number): number => (Number.isInteger(v) && v >= 0 && v <= MAX_NUMBER ? v : 0);
/**
 * The operator's forensic report (exportSecurityReport) is recorded but counts for no rule: working on a case must not look
 * like a burst. `functionName` is set by our functions, never by a client (logActivity writes its own name).
 */
export const REPORT_FUNCTION = 'exportSecurityReport';
const isPiiExport = (a: SecurityActivityModel): boolean => a.details?.['pii'] === 'true' && a.functionName !== REPORT_FUNCTION;
const rowsOf = (a: SecurityActivityModel): number => amount(Number(a.details?.['rows']));

/** The pii `export` activities of the last hour in `acts` (E1's window). Pure. */
const piiExportsLastHour = (acts: readonly SecurityActivityModel[], now: Date): SecurityActivityModel[] =>
  acts.filter((a) => a.type === 'export' && Date.parse(a.at) >= now.getTime() - HOUR_MS && isPiiExport(a));

/** Sum of `details.rows` of `acts`. Pure. */
const rowsTotal = (acts: readonly SecurityActivityModel[]): number => acts.reduce((sum, a) => sum + rowsOf(a), 0);

/**
 * The decision for an export or print: the signals of the current one plus the actor's past `export`
 * activities (`details.pii` / `details.rows`) in `ctx`. The event type is `exportAfterSuspicious` when E2, E3 or
 * T6 fires, else `exportBurst` when E1 fires, else the input's `type`. Always raises (a plain export is `info`). Pure.
 */
export function exportDecision(ctx: ActorContext, s: ExportDecisionInput, now: Date): Decision {
  const pastPii = piiExportsLastHour(ctx.activities, now);
  const r = evaluateExportRules({
    kind: s.kind,
    pii: s.pii,
    rows: s.rows,
    piiExportsLastHour: pastPii.length + (s.pii ? 1 : 0),
    piiRowsLastHour: Math.max(rowsTotal(pastPii) + (s.pii ? s.rows : 0), s.hourRows ?? 0),
    piiExportIn90d: countSince(ctx.activities, 'export', NINETY_DAYS_MS, now, (a) => isPiiExport(a) && a.details?.['kind'] !== 'print') > 0,
    takeoverWithin24h: ctx.takeoverWithin24h,
    countryAllowed: ctx.countryAllowed,
    impersonated: s.impersonated,
    carddavNewNetwork: s.carddavNewNetwork,
  });
  const fired = r.rules as readonly string[];
  const type: SecurityEventType = fired.some((id) => SUSPICIOUS_EXPORT_RULES.includes(id))
    ? 'exportAfterSuspicious'
    : fired.includes('exportBurst') ? 'exportBurst' : s.type;
  return { type, rules: r.rules, score: r.score, raise: true };
}
