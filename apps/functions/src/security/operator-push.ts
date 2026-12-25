// Operator push for a security event (spec 1.228 §6.1): at most one push per (subject, type) per 6 h
// to the operators (admins of the `bka` tenant), at or above the event tenant's alert threshold. The
// window is claimed on a server-only `security-counters/push_<hash>` doc, not on the event: events
// aggregate per hour, so a finding that recurs every hour opens a new event each time.
// Never throws: it is called from the session path, where detection must fail open.
import { createHash } from 'node:crypto';
import { logger } from 'firebase-functions/v2';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { INFRA_RULE_SCORES, RANSOMWARE_RULE_SCORES, severityAtLeast } from '@okr/security-event-util';
import type { InfraRuleId, RansomwareRuleId } from '@okr/security-event-util';
import { AppConfigCollection, PersonCollection, SecurityCountersCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityEventModel, SecuritySeverity } from '@okr/shared-models';
import { OPERATOR_TENANT_ID } from '@okr/shared-util-core';
import { isOperatorUserData } from '@okr/shared-util-functions';
import { pushToPersons } from '../srv/push';
import { appendHistory } from './history';

const DEFAULT_THRESHOLD: SecuritySeverity = 'medium';
const PUSH_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** a claim is deleted by the Firestore TTL on `expireAt`, long after the 6 h it must hold */
const CLAIM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** `security-counters/<id>`: health of the detection (`sweepAt`, `sweepError`, `truncatedAt`, `pushFailedAt`, `pushFailedEventKey`, of the
 *  watchdog `reported`, `watchedSince`, and of the audit heartbeat `heartbeatAt`, `heartbeatFrom`, `auditAt`, see audit-heartbeat.ts), ISO times; written with merge. */
export const HEALTH_DOC_ID = 'health';
const MAX_NAME = 40;

async function thresholdOf(event: SecurityEventModel): Promise<SecuritySeverity> {
  const tenantId = event.tenants[0];
  if (!tenantId || tenantId === 'system') return DEFAULT_THRESHOLD;
  try {
    const snap = await getFirestore().collection(AppConfigCollection).doc(tenantId).get();
    const value = (snap.get('security') as { alertSeverity?: SecuritySeverity } | undefined)?.alertSeverity;
    return value ?? DEFAULT_THRESHOLD;
  } catch (err) {
    logger.warn('notifyOperators: threshold lookup failed, using the default:', err);
    return DEFAULT_THRESHOLD;
  }
}

export interface Operator {
  uid: string;
  /** '' when the user has none */
  personKey: string;
}

/** The operators (admins of the `bka` tenant). Throws when they cannot be read. */
export async function operatorsOf(): Promise<Operator[]> {
  const snap = await getFirestore().collection(UserCollection).where('tenants', 'array-contains', OPERATOR_TENANT_ID).get();
  return snap.docs
    .filter((d) => isOperatorUserData(d.data() as Record<string, unknown>))
    .map((d) => ({ uid: d.id, personKey: String(d.get('personKey') ?? '') }));
}

async function operatorPersonKeys(): Promise<string[]> {
  return [...new Set((await operatorsOf()).map((o) => o.personKey).filter((k) => k !== ''))];
}

/** The person's name; empty when the event has no person or it cannot be read. */
async function personNameOf(event: SecurityEventModel): Promise<string> {
  if (!event.personKey) return '';
  try {
    const snap = await getFirestore().collection(PersonCollection).doc(event.personKey).get();
    return `${snap.get('firstName') ?? ''} ${snap.get('lastName') ?? ''}`.trim();
  } catch {
    return '';
  }
}

/** Types whose `details.by` names the writer (a uid, or `<authType>:<id>` for a function or the console). */
const WRITER_TYPES: readonly string[] = ['roleChanged', 'groupAdminChanged'];

/**
 * The name of the writer of a role or group-admin change (`details.by`): the person of that user, empty when
 * the writer is no user (a function or the console), unknown or unreadable. Never throws.
 */
async function writerNameOf(event: SecurityEventModel): Promise<string> {
  const by = String(event.details?.['by'] ?? '');
  if (!WRITER_TYPES.includes(event.type) || !by || by.includes(':') || by.includes('/')) return '';
  try {
    const personKey = String((await getFirestore().collection(UserCollection).doc(by).get()).get('personKey') ?? '');
    if (!personKey) return '';
    const snap = await getFirestore().collection(PersonCollection).doc(personKey).get();
    return `${snap.get('firstName') ?? ''} ${snap.get('lastName') ?? ''}`.trim();
  } catch {
    return '';
  }
}

function countryName(code: string): string {
  if (!code) return '';
  try {
    return new Intl.DisplayNames('de', { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Text typed by an attacker may reach the push: whitespace and control characters collapse, 40 characters at most. */
function tidy(text: string): string {
  return Array.from(text.replace(/[\s\p{Cc}]+/gu, ' ').trim()).slice(0, MAX_NAME).join('').trim();
}

/** Who a counted finding concerns: the person, else the login name, else the network (never the uid). */
function werOf(event: SecurityEventModel, personName: string): string {
  const name = tidy(personName) || tidy(event.loginName ?? '');
  if (name) return name;
  const country = countryName(event.country);
  return country ? `einem Netz in ${country}` : 'einem unbekannten Netz';
}

const RANSOMWARE_TEXTS: Readonly<Record<RansomwareRuleId, string>> = {
  massWipe: 'viele Daten gelöscht',
  massOverwrite: 'viele Daten überschrieben',
  encryptedContent: 'Inhalte sehen verschlüsselt aus',
  recoveryTampering: 'Sicherung oder Protokollierung verändert',
  iamChange: 'Zugriffsrechte auf das Projekt geändert',
  exfiltration: 'grosse Datenmenge gelesen oder exportiert',
  canary: 'Zugriff auf einen Köder',
};
const INFRA_TEXTS: Readonly<Record<InfraRuleId, string>> = {
  rulesRelease: 'Zugriffsregeln',
  functionDeploy: 'Serverfunktionen',
  secretChange: 'geheime Schlüssel (gelesen oder geändert)',
  appCheckChange: 'Schutz der App vor fremden Zugriffen (App Check)',
};

/** The text of the gravest rule of the event (repeats within the hour may add rules); undefined when none is known. */
function gravestText<R extends string>(
  rules: readonly string[], texts: Readonly<Record<R, string>>, scores: Readonly<Record<R, number>>,
): string | undefined {
  const [top] = (Object.keys(texts) as R[]).filter((r) => rules.includes(r)).sort((a, b) => scores[b] - scores[a]);
  return top && texts[top];
}

/**
 * The push text. Pure. `personName` is the person's name, empty when there is none. Session
 * findings name the person, else the login name (never the uid); the Logbuch clause appears only when the rowing rule fired.
 * `writerName` is the name of who changed a role or group leadership (writerNameOf), empty when unknown; no uid,
 * group key or `details.target` is ever printed.
 */
export function pushBodyOf(event: SecurityEventModel, personName: string, writerName = ''): string {
  switch (event.type) {
    case 'loginFailedBurst': return `Viele fehlgeschlagene Anmeldungen: ${event.count} Versuche, ${werOf(event, personName)}`;
    case 'enumeration': return `Jemand probiert Anmeldenamen aus: ${event.count} unbekannte Namen, ${werOf(event, personName)}`;
    case 'resetBurst': return `Viele Passwort-Rücksetzungen: ${event.count} Anfragen, ${werOf(event, personName)}`;
    case 'rejectedBurst': return `Ungewöhnlich viele abgewiesene Anfragen: ${event.count} in einer Stunde`;
    case 'paymentFraud': return `Mögliche Zahlungsumleitung: ${wer(event, personName)}`;
    case 'massMailing': return `Massenversand an ${event.count ?? 0} Empfänger: ${wer(event, personName)}`;
    case 'massDelete': return `Viele Löschungen: ${event.count ?? 0} in einer Stunde, ${wer(event, personName)}`;
    case 'persistence': return `Neuer Zugang eingerichtet: ${wer(event, personName)}`;
    case 'vaultProbe': return `Mehrere falsche Tresor-Passwörter: ${wer(event, personName)}`;
    case 'export': case 'exportBurst': case 'exportAfterSuspicious': return `Datenexport: ${wer(event, personName)}, ${event.count ?? 0} Zeilen`;
    case 'roleChanged': return `Rollen geändert bei ${wer(event, personName)}, durch ${tidy(writerName) || 'ein unbekanntes Konto'}`;
    case 'groupAdminChanged': return `Gruppenleitung geändert durch ${tidy(writerName) || 'ein unbekanntes Konto'}`;
    case 'credentialChanged': return event.rules.includes('operatorAccountOff')
      ? `Das Login eines Betreibers ist gesperrt oder gelöscht: ${wer(event, personName)}`
      : `Zugangsdaten geändert: ${wer(event, personName)}`;
    case 'adminAction': return `Admin-Aktion ${tidy(event.details?.['action'] ?? '') || 'unbekannt'}: ${wer(event, personName)}`;
    case 'callDenied': return event.rules.includes('deniedAdminCall')
      ? `Admin-Funktion verweigert: ${deniedWer(event, personName)}`
      : `Viele abgewiesene Aufrufe: ${event.count ?? 0} in einer Stunde, ${deniedWer(event, personName)}`;
    case 'blockedSignIn': return `Anmeldung blockiert: ${wer(event, personName)} aus ${countryName(event.country)}`;
    // the principal (an email) and the resource stay in the event
    case 'ransomware': return `Möglicher Angriff: ${gravestText(event.rules, RANSOMWARE_TEXTS, RANSOMWARE_RULE_SCORES) ?? 'unbekannte Ursache'}`;
    case 'infraChange':
      // «ausgeschaltet» only when the log entry proves it
      if (event.details?.['enforcement'] === 'off') return 'Änderung ausserhalb eines Wartungsfensters: der Schutz der App (App Check) ist ausgeschaltet';
      return `Änderung ausserhalb eines Wartungsfensters: ${gravestText(event.rules, INFRA_TEXTS, INFRA_RULE_SCORES) ?? 'unbekannter Bereich'}`;
    case 'detectionDown': return event.rules.includes('overload')
      ? 'Die Sicherheitsüberwachung war überlastet, einzelne Vorgänge wurden nicht geprüft'
      : event.rules.includes('auditDown')
        ? 'Änderungen am Google-Projekt werden nicht mehr überwacht'
        : 'Die Sicherheitsüberwachung läuft nicht mehr';
    default: return sessionBodyOf(event, personName || event.loginName || 'ein unbekanntes Konto');
  }
}

/** The actor of an activity finding: the person, else the login name, else a generic phrase (never the uid). */
function wer(event: SecurityEventModel, personName: string): string {
  return tidy(personName) || tidy(event.loginName ?? '') || 'ein unbekanntes Konto';
}

/**
 * Who a denied call concerns: the person only. The login name of a denial is the login email, and the subject of
 * an anonymous one is its network: neither is printed.
 */
function deniedWer(event: SecurityEventModel, personName: string): string {
  return tidy(personName) || (event.uid ? 'ein unbekanntes Konto' : 'eine Netzwerkadresse');
}

function sessionBodyOf(event: SecurityEventModel, personName: string): string {
  const country = countryName(event.country);
  const where = country ? `aus ${country}` : 'aus unbekanntem Land';
  const network = event.asnOrg ? ` (${event.asnOrg})` : '';
  const logbook = event.rules.includes('rowing') ? ', während eine Logbuch-Fahrt offen ist' : '';
  return `Ungewöhnliche Sitzung: ${personName} ${where}${network}${logbook}`;
}

/** `subject|type` of an event: its dedupe key without the hour (the subject is already hashed for anonymous events). */
export function pushSubjectOf(event: Pick<SecurityEventModel, 'dedupeKey' | 'uid' | 'type'>): string {
  const key = String(event.dedupeKey ?? '');
  const cut = key.lastIndexOf('|');
  return cut > 0 ? key.slice(0, cut) : `${event.uid ?? ''}|${event.type}`;
}

/** Id of the push claim doc: a hash, so no uid or IP appears in it. */
export const pushClaimIdOf = (subjectType: string): string =>
  `push_${createHash('sha256').update(subjectType).digest('hex').slice(0, 16)}`;

/** Claims the 6 h window of (subject, type) at `nowIso`; false when another push already holds it. */
async function claimPush(event: SecurityEventModel, nowIso: string): Promise<boolean> {
  const db = getFirestore();
  const ref = db.collection(SecurityCountersCollection).doc(pushClaimIdOf(pushSubjectOf(event)));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const last = String(snap.get('lastPushAt') ?? '');
    if (last && Date.parse(nowIso) - Date.parse(last) < PUSH_INTERVAL_MS) return false;
    tx.set(ref, { lastPushAt: nowIso, type: event.type, expireAt: Timestamp.fromMillis(Date.parse(nowIso) + CLAIM_TTL_MS) });
    return true;
  });
}

/** Frees the window claimed at `nowIso`, but only while the claim still carries it: a push that claimed it meanwhile keeps it. Never throws. */
async function releasePush(event: SecurityEventModel, nowIso: string): Promise<void> {
  try {
    const db = getFirestore();
    const ref = db.collection(SecurityCountersCollection).doc(pushClaimIdOf(pushSubjectOf(event)));
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && snap.get('lastPushAt') === nowIso) tx.delete(ref);
    });
  } catch (err) {
    logger.warn('notifyOperators: push window not freed:', err);
  }
}

/** Notes a failed push on the health doc (read by the watchdog). Never throws. */
async function recordPushFailed(event: SecurityEventModel): Promise<void> {
  try {
    await getFirestore().collection(SecurityCountersCollection).doc(HEALTH_DOC_ID)
      .set({ pushFailedAt: new Date().toISOString(), pushFailedEventKey: event.okey }, { merge: true });
  } catch (err) {
    logger.warn('notifyOperators: push failure not recorded:', err);
  }
}

/** Bookkeeping after a delivered push: it went out, so a failure here must not read as a failed push. */
async function recordPushSent(event: SecurityEventModel, nowIso: string, recipients: number, sent: number, failed: number): Promise<void> {
  try {
    await getFirestore().collection(SecurityEventCollection).doc(event.okey).update({ lastPushAt: nowIso });
    await appendHistory(event.okey, {
      by: 'system:notifyOperators', kind: 'pushSent', text: `Push an ${recipients} Operator(en), ${sent} Gerät(e) erreicht`,
      details: { recipients: String(recipients), sent: String(sent), failed: String(failed) },
    });
  } catch (err) {
    logger.warn('notifyOperators: push sent, but not recorded on the event:', err);
  }
}

/**
 * True when a push went out. Never throws. A push that fails after the threshold check (no operator,
 * no device reached, an exception) frees its 6 h window so the next raise retries, and is noted on the
 * health doc. Below the threshold, or with the window held by another push, nothing is recorded.
 */
export async function notifyOperators(event: SecurityEventModel): Promise<boolean> {
  let claimedAt = '';
  try {
    if (!severityAtLeast(event.severity, await thresholdOf(event))) return false;
    try {
      const recipients = await operatorPersonKeys();
      if (recipients.length === 0) {
        await recordPushFailed(event);
        return false;
      }
      const nowIso = new Date().toISOString();
      if (!(await claimPush(event, nowIso))) return false;
      claimedAt = nowIso;
      const [personName, writerName] = await Promise.all([personNameOf(event), writerNameOf(event)]);
      const body = pushBodyOf(event, personName, writerName);
      const res = await pushToPersons(recipients, {
        source: 'security', type: 'security', tenantId: OPERATOR_TENANT_ID, title: 'Sicherheitshinweis', body,
        url: `/operator/security/${event.okey}`, channelId: `security-${event.okey}`,
      }, 'notifyOperators');
      const sent = res?.sent ?? 0;
      if (sent === 0) {
        logger.warn(`notifyOperators: no push delivered for ${event.okey} (${recipients.length} operator(s), ${res?.failed ?? 0} failed)`);
        await releasePush(event, claimedAt);
        await recordPushFailed(event);
        return false;
      }
      await recordPushSent(event, claimedAt, recipients.length, sent, res.failed);
      return true;
    } catch (err) {
      logger.error('notifyOperators failed:', err);
      if (claimedAt) await releasePush(event, claimedAt);
      await recordPushFailed(event);
      return false;
    }
  } catch (err) {
    logger.error('notifyOperators failed:', err);
    return false;
  }
}
