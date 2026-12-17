import type { SecuritySeverity } from '@okr/shared-models';

/** Spec 1.228 §5. Pure rules, shared by Cloud Functions and the detail view. */

export const DEFAULT_ALLOWED_COUNTRIES: readonly string[] = ['CH', 'DE', 'AT', 'IT', 'FR', 'LI'];

/** Autonomous systems of cloud / hosting providers (a person's home or mobile network is never one). */
export const HOSTING_ASNS: ReadonlySet<number> = new Set([
  16509, 14618, // Amazon AWS
  396982, // Google Cloud
  8075, // Microsoft Azure
  14061, // DigitalOcean
  24940, // Hetzner
  16276, // OVH
  20473, // Vultr
  9009, // M247
  60068, 212238, // Datacamp
  63949, // Linode
  51167, // Contabo
]);

export type SessionRuleId = 'foreign' | 'travel' | 'newNet' | 'newDevice' | 'rowing' | 'parallel' | 'vpnHosting' | 'pwReset' | 'dormant';

/** Evaluation order = order of the union above. */
export const SESSION_RULE_IDS: readonly SessionRuleId[] = [
  'foreign', 'travel', 'newNet', 'newDevice', 'rowing', 'parallel', 'vpnHosting', 'pwReset', 'dormant',
];

export const SESSION_RULE_SCORES: Readonly<Record<SessionRuleId, number>> = {
  foreign: 60,
  travel: 70,
  newNet: 15,
  newDevice: 15,
  rowing: 40,
  parallel: 30,
  vpnHosting: 25,
  pwReset: 40,
  dormant: 30,
};

const TRAVEL_WINDOW_MS = 2 * 60 * 60 * 1000;
const ROWING_MIN_MS = 10 * 60 * 1000;
/** `pwReset` looks back this far; the functions look for a reset in the same window */
export const PASSWORD_RESET_WINDOW_MS = 60 * 60 * 1000;
const PRIVILEGED_FACTOR = 1.5;

export interface SessionSignals {
  now: string; // ISO UTC
  country: string;
  asn: number;
  deviceFingerprint: string; // `${browser}|${os}|${platform}`
  allowedCountries: readonly string[];
  knownAsns: readonly number[]; // empty for a first-ever session
  knownDevices: readonly string[]; // empty for a first-ever session
  isPrivileged: boolean; // admin, privileged or an accounting role
  openTripStartedAt: string | null; // ISO UTC of the person's open Logbuch trip
  otherActiveSessions: readonly { country: string; asn: number }[];
  recentCountries: readonly { country: string; at: string }[]; // this user's sessions, last 2 h
  passwordResetAt: string | null; // ISO UTC of the last password reset
  isDormant: boolean; // an old account not used for a long time
}

export interface RuleResult<R extends string = string> {
  rules: R[];
  score: number;
  severity: SecuritySeverity;
}

const SEVERITY_ORDER: readonly SecuritySeverity[] = ['info', 'low', 'medium', 'high'];

export function severityOf(score: number): SecuritySeverity {
  if (score >= 90) return 'high';
  if (score >= 60) return 'medium';
  if (score >= 30) return 'low';
  return 'info';
}

export function severityAtLeast(a: SecuritySeverity, threshold: SecuritySeverity): boolean {
  return SEVERITY_ORDER.indexOf(a) >= SEVERITY_ORDER.indexOf(threshold);
}

export function evaluateSessionRules(s: SessionSignals): RuleResult<SessionRuleId> {
  const now = Date.parse(s.now);
  const hasCountry = s.country !== '';
  const fired = new Set<SessionRuleId>();

  if (hasCountry && !s.allowedCountries.includes(s.country)) fired.add('foreign');

  if (hasCountry) {
    const travelled = s.recentCountries.some((r) => {
      const age = now - Date.parse(r.at);
      return r.country !== '' && r.country !== s.country && age >= 0 && age <= TRAVEL_WINDOW_MS;
    });
    if (travelled) fired.add('travel');
  }

  const isUnknownNet = s.asn > 0 && !s.knownAsns.includes(s.asn);
  const isNewNet = isUnknownNet && s.knownAsns.length > 0;
  if (isNewNet) fired.add('newNet');
  if (s.knownDevices.length > 0 && s.deviceFingerprint !== '' && !s.knownDevices.includes(s.deviceFingerprint)) fired.add('newDevice');

  if (s.openTripStartedAt !== null && now - Date.parse(s.openTripStartedAt) > ROWING_MIN_MS) fired.add('rowing');

  if (hasCountry && s.otherActiveSessions.some((o) => o.country !== '' && o.country !== s.country && o.asn !== s.asn)) fired.add('parallel');

  if (HOSTING_ASNS.has(s.asn)) fired.add('vpnHosting');

  // also without any known network: they are forgotten by the time an account counts as dormant
  const isDormantOnUnknownNet = s.isDormant && isUnknownNet;
  if (isDormantOnUnknownNet) fired.add('dormant');

  // not for a new member who sets the first password: no known network yet, and not dormant
  if ((isNewNet || isDormantOnUnknownNet) && s.passwordResetAt !== null) {
    const age = now - Date.parse(s.passwordResetAt);
    if (age >= 0 && age <= PASSWORD_RESET_WINDOW_MS) fired.add('pwReset');
  }

  const rules = SESSION_RULE_IDS.filter((id) => fired.has(id));
  const sum = rules.reduce((acc, id) => acc + SESSION_RULE_SCORES[id], 0);
  const score = s.isPrivileged ? Math.floor(sum * PRIVILEGED_FACTOR) : sum;
  return { rules, score, severity: severityOf(score) };
}
