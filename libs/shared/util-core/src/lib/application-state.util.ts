import type { ApplicationCourseState, ApplicationState } from '@okr/shared-models';

/**
 * Application states (2026-12-14). Pure helpers shared by the app and the Cloud Functions; the inputs
 * may be raw Firestore values of documents written before the new states (or by an older client).
 */

const LEGACY_STATE_MAP: Record<string, ApplicationState> = {
  'applied':          'open',
  'reviewing':        'open',
  'closed.approved':  'admitted',
  'closed.denied':    'closed.aborted',   // the club refused
  'closed.cancelled': 'closed.declined',  // the applicant withdrew
};

const STATES: readonly string[] = ['open', 'waitlist', 'invited', 'inCourse', 'admitted', 'closed.aborted', 'closed.declined'];

/**
 * The current state of a stored application. A legacy open application takes its course answer into
 * account: invited → invited, accepted → inCourse, declined → waitlist. Unknown or missing → open.
 */
export function normalizeApplicationState(state: string | undefined | null, courseState?: ApplicationCourseState | string | null): ApplicationState {
  const raw = state ?? '';
  if (STATES.includes(raw)) return raw as ApplicationState;
  const mapped = LEGACY_STATE_MAP[raw] ?? 'open';
  if (mapped !== 'open') return mapped;
  switch (courseState ?? '') {
    case 'invited':  return 'invited';
    case 'accepted': return 'inCourse';
    case 'declined': return 'waitlist';
    default:         return 'open';
  }
}

/** Ended for good: aborted by the club or declined by the applicant (legacy values included). */
export function isClosedApplicationState(state: string | undefined | null): boolean {
  return normalizeApplicationState(state).startsWith('closed.');
}

/** Still in progress: neither admitted nor ended (legacy values included). */
export function isActiveApplicationState(state: string | undefined | null): boolean {
  const s = normalizeApplicationState(state);
  return s !== 'admitted' && !s.startsWith('closed.');
}

/**
 * The state after the applicant answered a course invitation: accepted → inCourse, declined → waitlist.
 * An admitted or ended application keeps its state.
 */
export function stateAfterCourseAnswer(state: string | undefined | null, answer: 'accepted' | 'declined'): ApplicationState {
  const s = normalizeApplicationState(state);
  if (!isActiveApplicationState(s)) return s;
  return answer === 'accepted' ? 'inCourse' : 'waitlist';
}
