// Operator push for a security event (spec 1.228 §6.1): one push per event per 6 h to the
// operators (admins of the `bka` tenant), at or above the event tenant's alert threshold.
// Never throws: it is called from the session path, where detection must fail open.
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { severityAtLeast } from '@okr/security-event-util';
import { AppConfigCollection, PersonCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityEventModel, SecuritySeverity } from '@okr/shared-models';
import { OPERATOR_TENANT_ID } from '@okr/shared-util-core';
import { isOperatorUserData } from '@okr/shared-util-functions';
import { pushToPersons } from '../srv/push';
import { appendHistory } from './history';

const DEFAULT_THRESHOLD: SecuritySeverity = 'medium';
const PUSH_INTERVAL_MS = 6 * 60 * 60 * 1000;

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

async function operatorPersonKeys(): Promise<string[]> {
  const snap = await getFirestore().collection(UserCollection).where('tenants', 'array-contains', OPERATOR_TENANT_ID).get();
  const keys = snap.docs
    .filter((d) => isOperatorUserData(d.data() as Record<string, unknown>))
    .map((d) => String(d.get('personKey') ?? ''))
    .filter((k) => k !== '');
  return [...new Set(keys)];
}

async function personNameOf(event: SecurityEventModel): Promise<string> {
  const fallback = event.loginName || event.uid || 'Unbekannt';
  if (!event.personKey) return fallback;
  try {
    const snap = await getFirestore().collection(PersonCollection).doc(event.personKey).get();
    const name = `${snap.get('firstName') ?? ''} ${snap.get('lastName') ?? ''}`.trim();
    return name || fallback;
  } catch {
    return fallback;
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

/** The push text. Pure; the Logbuch clause appears only when the rowing rule fired. */
export function pushBodyOf(event: SecurityEventModel, personName: string): string {
  const country = countryName(event.country);
  const where = country ? `aus ${country}` : 'aus unbekanntem Land';
  const network = event.asnOrg ? ` (${event.asnOrg})` : '';
  const logbook = event.rules.includes('rowing') ? ', während sie im Logbuch eingetragen ist' : '';
  return `Ungewöhnliche Sitzung: ${personName} ${where}${network}${logbook}`;
}

/** Claims the 6 h window on the event doc; false when another push already holds it. */
async function claimPush(eventKey: string, nowIso: string): Promise<boolean> {
  const db = getFirestore();
  const ref = db.collection(SecurityEventCollection).doc(eventKey);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const last = String(snap.get('lastPushAt') ?? '');
    if (last && Date.parse(nowIso) - Date.parse(last) < PUSH_INTERVAL_MS) return false;
    tx.update(ref, { lastPushAt: nowIso });
    return true;
  });
}

/** True when a push went out. Never throws. */
export async function notifyOperators(event: SecurityEventModel): Promise<boolean> {
  try {
    if (!severityAtLeast(event.severity, await thresholdOf(event))) return false;
    const recipients = await operatorPersonKeys();
    if (recipients.length === 0) return false;
    if (!(await claimPush(event.okey, new Date().toISOString()))) return false;
    const body = pushBodyOf(event, await personNameOf(event));
    await pushToPersons(recipients, {
      type: 'security', tenantId: OPERATOR_TENANT_ID, title: 'Sicherheitshinweis', body,
      url: `/operator/security/${event.okey}`, channelId: `security-${event.okey}`,
    }, 'notifyOperators');
    await appendHistory(event.okey, {
      by: 'system:notifyOperators', kind: 'pushSent', text: `Push an ${recipients.length} Operator(en)`,
      details: { recipients: String(recipients.length) },
    });
    return true;
  } catch (err) {
    logger.error('notifyOperators failed:', err);
    return false;
  }
}
