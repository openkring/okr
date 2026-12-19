import { SecurityLockDocId } from '@okr/shared-models';
import type { SecurityLockModel } from '@okr/shared-models';
import { fill } from '@okr/shared-util-core';

import type { SecurityEventPageI18n } from './security-event-i18n';
import { formatIsoDateTime } from './security-event-list.util';

/** Pure helpers of the project write lock and the forensic report on `/operator/security` (spec 1.228 §4.9, §6.3). */

/** The limit of the reason; mirrors REASON_MAX of `setSecurityLock`. */
export const SECURITY_LOCK_REASON_LENGTH = 500;

/** The docs of the collection `security` as Firestore answered them; only the doc `lock` counts. */
export interface SecurityLockSnapshot {
  items: readonly (Partial<SecurityLockModel> & { okey: string })[];
  /** from the local copy only: the server has not confirmed it */
  fromCache: boolean;
  failed: boolean;
}

export type SecurityLockState =
  | { kind: 'loading' | 'unknown' | 'open' }
  | { kind: 'locked'; lock: Partial<SecurityLockModel> };

/** How long the page waits for the server before it says that the state is not known. */
export const SECURITY_LOCK_WAIT_MS = 5000;

/**
 * Any existing doc locks, whatever it holds, and only the server can say that it is missing. Without an answer of the
 * server the state is loading until `ageMs`, the time since the read began, reaches the limit; a failed read is unknown at once.
 */
export function securityLockStateOf(snapshot: SecurityLockSnapshot | undefined, ageMs: number): SecurityLockState {
  if (snapshot?.failed) return { kind: 'unknown' };
  if (!snapshot || snapshot.fromCache) return { kind: ageMs < SECURITY_LOCK_WAIT_MS ? 'loading' : 'unknown' };
  const lock = snapshot.items.find((d) => d.okey === SecurityLockDocId);
  return lock ? { kind: 'locked', lock } : { kind: 'open' };
}

export type SecurityActor = { kind: 'auto'; rule: string } | { kind: 'user'; uid: string } | { kind: 'system' } | { kind: 'none' };

const AUTO_PREFIX = 'auto:';
const SYSTEM_PREFIX = 'system:';

/** Who did it: `by` is a uid, `auto:<rule>` for the automatic lock, or `system:<function>`. */
export function securityActorOf(by: string | undefined): SecurityActor {
  if (!by) return { kind: 'none' };
  if (by.startsWith(SYSTEM_PREFIX)) return { kind: 'system' };
  return by.startsWith(AUTO_PREFIX) ? { kind: 'auto', rule: by.slice(AUTO_PREFIX.length) } : { kind: 'user', uid: by };
}

type SecurityActorTexts = Record<'actor_operator' | 'actor_automatic', () => string>;

/** The label of a rule; one without a label gets a neutral text, never its id. */
export function securityRuleLabel(id: string, texts: Pick<SecurityActorTexts, 'actor_automatic'>, ruleLabel: (id: string) => string | undefined): string {
  return ruleLabel(id) || texts.actor_automatic();
}

/** Who wrote an entry of the case history. It never shows a uid, a rule id or the name of a function. */
export function securityActorLabel(
  by: string, texts: SecurityActorTexts, ruleLabel: (id: string) => string | undefined, nameOf: (uid: string) => string,
): string {
  const actor = securityActorOf(by);
  switch (actor.kind) {
    case 'auto': return securityRuleLabel(actor.rule, texts, ruleLabel);
    case 'user': return nameOf(actor.uid) || texts.actor_operator();
    case 'system': return texts.actor_automatic();
    case 'none': return '';
  }
}

/** «when · who», without a separator where one of the two is missing. */
export const securityWhenWho = (...parts: string[]): string => parts.filter(Boolean).join(' · ');

type SecurityLockTextKey =
  | 'lock_locked_by' | 'lock_locked_auto' | 'lock_locked_auto_plain' | 'lock_locked_plain' | 'lock_since_unknown' | 'lock_by_operator'
  | 'lock_reason' | 'lock_open' | 'lock_unknown' | 'lock_loading';

export type SecurityLockTexts = Record<SecurityLockTextKey, () => string>;

export interface SecurityLockBanner {
  tone: 'danger' | 'warning' | '';
  text: string;
  /** '' for an automatic lock: its stored reason only repeats the rule, as a raw id */
  reason: string;
  canLock: boolean;
  canUnlock: boolean;
}

function lockedText(lock: Partial<SecurityLockModel>, texts: SecurityLockTexts, ruleLabel: (id: string) => string | undefined, nameOf: (uid: string) => string): string {
  const since = lock.since ? formatIsoDateTime(lock.since) : texts.lock_since_unknown();
  const actor = securityActorOf(lock.by);
  if (actor.kind === 'none') return fill(texts.lock_locked_plain(), { since });
  if (actor.kind === 'system') return fill(texts.lock_locked_auto_plain(), { since });
  if (actor.kind === 'user') return fill(texts.lock_locked_by(), { since, by: nameOf(actor.uid) || texts.lock_by_operator() });
  const rule = ruleLabel(actor.rule);
  return rule ? fill(texts.lock_locked_auto(), { since, rule }) : fill(texts.lock_locked_auto_plain(), { since });
}

/** The banner of the operator page. It never shows a uid or a rule id. */
export function securityLockBanner(
  state: SecurityLockState, texts: SecurityLockTexts, ruleLabel: (id: string) => string | undefined, nameOf: (uid: string) => string,
): SecurityLockBanner {
  switch (state.kind) {
    case 'loading': return { tone: '', text: texts.lock_loading(), reason: '', canLock: false, canUnlock: false };
    case 'open': return { tone: '', text: texts.lock_open(), reason: '', canLock: true, canUnlock: false };
    case 'unknown': return { tone: 'warning', text: texts.lock_unknown(), reason: '', canLock: true, canUnlock: true };
    case 'locked': {
      const { lock } = state;
      const hasReason = !!lock.reason && securityActorOf(lock.by).kind !== 'auto';
      return {
        tone: 'danger', text: lockedText(lock, texts, ruleLabel, nameOf),
        reason: hasReason ? fill(texts.lock_reason(), { reason: lock.reason ?? '' }) : '',
        canLock: false, canUnlock: true,
      };
    }
  }
}

type PageKey = keyof SecurityEventPageI18n;

/** The text after `setSecurityLock`; without a change the state held already and the new reason was not stored. */
export function securityLockResultKey(readOnly: boolean, changed: boolean): PageKey {
  if (changed) return readOnly ? 'lock_result_locked' : 'lock_result_unlocked';
  return readOnly ? 'lock_result_already_locked' : 'lock_result_already_open';
}

const codeOf = (error: unknown): string => String((error as { code?: unknown } | undefined)?.code ?? '').replace(/^functions\//, '');

export function securityLockErrorKey(error: unknown): PageKey {
  return codeOf(error) === 'permission-denied' ? 'result_denied' : 'result_failed';
}

export function securityReportErrorKey(error: unknown): PageKey {
  switch (codeOf(error)) {
    case 'permission-denied': return 'result_denied';
    case 'not-found': return 'result_not_found';
    // the function may still finish: the case history tells
    case 'deadline-exceeded': return 'report_timeout';
    default: return 'report_failed';
  }
}
