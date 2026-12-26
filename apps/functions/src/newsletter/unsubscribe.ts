// apps/functions/src/newsletter/unsubscribe.ts
//
// Signing off a newsletter (spec 1.169 §5.4):
// - `newsletterUnsubscribe`: the personal link of every issue, `?p=<personKey>&g=<groupKey>&h=<signature>`.
//   GET only shows a page (mail scanners prefetch links and must not sign anybody off): every active subscription
//   of the person in the linked newsletter's tenant(s), the linked one preselected (spec 1.213 §5.8). POST to the
//   same URL ends them: the form's `keys` (only active subscriptions of that person in those tenants count,
//   anything else is ignored) or `all=1`; a POST without either — the mail client's RFC 8058 one-click
//   `List-Unsubscribe=One-Click` — ends only the linked newsletter.
// - `leaveNewsletter`: the in-app leave action, for the subscriber or a manager of the newsletter (spec 1.213 §5.2:
//   contentAdmin / memberAdmin / privileged / admin of the tenant, an admin of the parent group or of the newsletter).
// Both end the subscription with `endSubscription`, which then applies the only-link rule (tenant-link.ts).

import { CallableRequest, HttpsError, onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { GroupCollection, NewsletterSubscriptionCollection } from '@okr/shared-models';
import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';

import { invitationLinkSecret } from '../calendar/answer-link';
import { brandOf, NO_TENANT_LINKS, tenantLinks } from '../calendar/deliver';
import { answerResultPage, Brand, escapeHtml, layout, primaryStyle } from '../calendar/mail';
import { ANSWER_PAGE_CSP } from '../email/mailing-answer.logic';
import { pageFrame } from '../email/mailing-answer';
import { toStoreDate } from '../srv/zurich-time';
import { canManage, loadViewer } from './access';
import { verifyNewsletterUnsubscribe } from './newsletter-link';
import { releasePersonIfUnlinked } from './tenant-link';
import { isActiveSubscription } from './tenant-link.logic';

import { onSecureCall } from '../_shared/secure-call';
const REGION = 'europe-west6';
const TITLE = 'Newsletter';
const INVALID = 'Dieser Link ist ungültig.';
const DONE = 'Du bist abgemeldet.';
const NOTHING_CHOSEN = 'Wähle mindestens einen Newsletter aus.';
/** Upper bound of the `keys` read from a POST body (the body is hostile; a person has far fewer newsletters). */
const MAX_KEYS = 50;

/**
 * Ends the person's active subscription(s) to the newsletter `groupKey` of `tenantId` (dateOfExit = today),
 * then applies the only-link rule — unless `release: false`, when the caller ends several and runs
 * `releaseAfterExit` once itself. 'notActive' when there was nothing to end: then nothing is written, so a
 * repeated click is harmless.
 */
export async function endSubscription(
  db: Firestore, tenantId: string, personKey: string, groupKey: string, today: string, opts: { release?: boolean } = {},
): Promise<'ended' | 'notActive'> {
  if (!tenantId || !personKey || !groupKey) return 'notActive';
  const ended = await db.runTransaction(async (tx) => {
    const snap = await tx.get(db.collection(NewsletterSubscriptionCollection)
      .where('tenants', 'array-contains', tenantId)
      .where('personKey', '==', personKey)
      .where('groupKey', '==', groupKey));
    const active = snap.docs.filter((d) => isActiveSubscription(d.data()));
    for (const d of active) tx.update(d.ref, { dateOfExit: today });
    return active.length > 0;
  });
  if (!ended) return 'notActive';
  if (opts.release !== false) await releaseAfterExit(db, tenantId, personKey, today);
  return 'ended';
}

/**
 * The only-link rule after an exit. A failure is logged, not thrown: the exit itself stands, and the person is
 * only kept longer than needed — never released by mistake.
 */
async function releaseAfterExit(db: Firestore, tenantId: string, personKey: string, today: string): Promise<void> {
  try {
    await releasePersonIfUnlinked(db, tenantId, personKey, today);
  } catch (err) {
    logger.error(`newsletter: only-link rule failed in ${tenantId} after an exit`, err);
  }
}

/** One active subscription of the person, as the landing page lists it. */
export interface UnsubscribeChoice { key: string; label: string; linked: boolean }

/** The signed link itself, relative to the page: the form posts back to it. */
function signedAction(personKey: string, groupKey: string, signature: string): string {
  const q = new URLSearchParams({ p: personKey, g: groupKey, h: signature });
  return escapeHtml(`?${q.toString()}`);
}

/**
 * The page behind the unsubscribe link; the form posts back to the same signed URL (ANSWER_PAGE_CSP allows
 * form-action 'self'), no script. One subscription: one question, one button. Several: a checkbox each (the
 * linked one checked), «Ausgewählte abbestellen» and «Von allen abbestellen».
 */
export function unsubscribePage(brand: Brand, choices: UnsubscribeChoice[], action: string, hint = ''): string {
  const buttonStyle = `${primaryStyle(brand)}border:0;cursor:pointer;font-size:16px;font-family:inherit;margin:0 8px 8px 0;`;
  const head = `<h1 style="font-size:20px;margin:0 0 8px;">${escapeHtml(TITLE)}</h1>`
    + (hint ? `<p><strong>${escapeHtml(hint)}</strong></p>` : '');
  if (choices.length === 1) {
    const [only] = choices;
    return layout(brand, head
      + `<p>${escapeHtml(`Möchtest du den Newsletter ${only.label} abbestellen?`)}</p>`
      + `<form method="post" action="${action}">`
      + `<input type="hidden" name="keys" value="${escapeHtml(only.key)}">`
      + `<button type="submit" name="action" value="selected" style="${buttonStyle}">Abmelden</button>`
      + `</form>`);
  }
  const boxes = choices.map((c) =>
    `<label style="display:block;margin:0 0 8px;">`
    + `<input type="checkbox" name="keys" value="${escapeHtml(c.key)}"${c.linked ? ' checked' : ''}> ${escapeHtml(c.label)}`
    + `</label>`).join('');
  return layout(brand, head
    + `<p>Welche Newsletter möchtest du abbestellen?</p>`
    + `<form method="post" action="${action}">`
    + `<div style="margin:0 0 16px;">${boxes}</div>`
    + `<button type="submit" name="action" value="selected" style="${buttonStyle}">Ausgewählte abbestellen</button>`
    + `<button type="submit" name="all" value="1" style="${buttonStyle}">Von allen abbestellen</button>`
    + `</form>`);
}

/** What the POST body asks for: `all`, chosen `keys` (bounded), or nothing (= the linked newsletter only). */
export type SignOffRequest = { kind: 'all' } | { kind: 'keys'; keys: Set<string> } | { kind: 'linked' };

export function signOffRequestOf(body: unknown): SignOffRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { kind: 'linked' };
  const b = body as Record<string, unknown>;
  if (b['all'] === '1') return { kind: 'all' };
  const raw = b['keys'];
  const parts = (Array.isArray(raw) ? raw : [raw])
    .slice(0, MAX_KEYS)
    .filter((v): v is string => typeof v === 'string')
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter((v) => v !== '' && v.length <= 200)
    .slice(0, MAX_KEYS);
  // the form always names its button; a body with neither keys nor the button is the one-click POST
  if (parts.length === 0 && b['action'] !== 'selected') return { kind: 'linked' };
  return { kind: 'keys', keys: new Set(parts) };
}

function param(req: { query: Record<string, unknown> }, name: string): string {
  const value = req.query[name];
  return typeof value === 'string' ? value : '';
}

export const newsletterUnsubscribe = onRequest(
  { region: REGION, secrets: [invitationLinkSecret, 'SENTRY_FUNCTIONS_DSN'], cors: false, maxInstances: 10 },
  async (req, res) => {
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    // tenant-editable frame: no script, forms only back to this function
    res.set('Content-Security-Policy', ANSWER_PAGE_CSP);
    if (req.method !== 'GET' && req.method !== 'POST') { res.set('Allow', 'GET, POST'); res.status(405).send(''); return; }

    let brand: Brand = { appName: '' };
    const show = (message: string, status = 200): void => {
      res.status(status).send(answerResultPage({ ...brand, title: TITLE, message }));
    };
    try {
      // The keys always come from the query: the page's form and the one-click POST both post to the link
      // itself; the one-click body (`List-Unsubscribe=One-Click`) carries nothing we need.
      const personKey = param(req, 'p');
      const groupKey = param(req, 'g');
      const secret = invitationLinkSecret.value();
      // The signature first, before any read: fail closed without a secret.
      if (secret === '' || !personKey || !groupKey || !verifyNewsletterUnsubscribe(personKey, groupKey, param(req, 'h'), secret)) {
        show(INVALID, 403);
        return;
      }

      const db = getFirestore();
      // All of the person's subscriptions; the linked newsletter's ones decide the tenant(s) in scope.
      // A subscription has exactly one tenant; the first active linked one brands the page.
      const all = (await db.collection(NewsletterSubscriptionCollection).where('personKey', '==', personKey).get()).docs
        .map((d) => ({ key: d.id, data: d.data() }));
      const linkedSubs = all.filter((s) => s.data['groupKey'] === groupKey);
      const scope = new Set(linkedSubs.map((s) => tenantOf(s.data)).filter((t) => t !== ''));
      const active = all.filter((s) => scope.has(tenantOf(s.data)) && isActiveSubscription(s.data));
      const tenantId = tenantOf((active.find((s) => s.data['groupKey'] === groupKey) ?? active[0] ?? linkedSubs[0])?.data ?? {});
      const links = tenantId ? await tenantLinks(tenantId) : NO_TENANT_LINKS;
      brand = { ...brandOf(links), ...(tenantId ? { frame: await pageFrame(tenantId) } : {}) };

      if (active.length === 0) { show(DONE); return; }
      const action = signedAction(personKey, groupKey, param(req, 'h'));
      if (req.method === 'GET') {
        res.status(200).send(unsubscribePage(brand, await choicesOf(db, active, groupKey), action));
        return;
      }

      const request = signOffRequestOf(req.body);
      const chosen = request.kind === 'all' ? active
        : request.kind === 'keys' ? active.filter((s) => request.keys.has(s.key))
          : active.filter((s) => s.data['groupKey'] === groupKey);
      if (chosen.length === 0) {
        // the linked newsletter, or a chosen one, already ended (a second click, a stale page): signed off, nothing to write
        const alreadyEnded = request.kind === 'linked' || (request.kind === 'keys' && all.some((s) =>
          request.keys.has(s.key) && scope.has(tenantOf(s.data)) && !isActiveSubscription(s.data)));
        if (alreadyEnded) { show(DONE); return; }
        // «Ausgewählte abbestellen» without a valid choice: nothing ends, the list again
        res.status(200).send(unsubscribePage(brand, await choicesOf(db, active, groupKey), action, NOTHING_CHOSEN));
        return;
      }
      const today = toStoreDate(new Date());
      // per (tenant, newsletter) once: endSubscription ends every active duplicate of it
      const pairs = new Map(chosen.map((s) => [`${tenantOf(s.data)}|${String(s.data['groupKey'] ?? '')}`, s]));
      const endedTenants = new Set<string>();
      for (const s of pairs.values()) {
        const t = tenantOf(s.data);
        if (await endSubscription(db, t, personKey, String(s.data['groupKey'] ?? ''), today, { release: false }) === 'ended') endedTenants.add(t);
      }
      // the only-link rule once per tenant, after all exits
      for (const t of endedTenants) await releaseAfterExit(db, t, personKey, today);
      logger.info(`newsletterUnsubscribe: ${pairs.size} exit(s) (${request.kind}, tenant ${[...endedTenants].join(',')})`);
      show(DONE);
    } catch (err) {
      // never log the keys or the signature
      logger.error('newsletterUnsubscribe: failed', err);
      if (res.headersSent) return;
      res.status(500).send(answerResultPage({ ...brand, title: 'Das hat nicht geklappt', message: 'Versuch es bitte nochmals.' }));
    }
  },
);

function tenantOf(doc: DocumentData): string {
  return Array.isArray(doc['tenants']) && typeof doc['tenants'][0] === 'string' ? doc['tenants'][0] : '';
}

/**
 * The listed newsletters, one per (tenant, newsletter): the current name, else the one copied onto the
 * subscription, and for a group's newsletter the group's name in brackets. The linked one first.
 */
async function choicesOf(db: Firestore, active: { key: string; data: DocumentData }[], linkedGroupKey: string): Promise<UnsubscribeChoice[]> {
  const unique = [...new Map(active.map((s) => [`${tenantOf(s.data)}|${String(s.data['groupKey'] ?? '')}`, s])).values()];
  const names = new Map<string, DocumentData | undefined>();
  const groupOf = async (key: string): Promise<DocumentData | undefined> => {
    if (!key) return undefined;
    if (!names.has(key)) names.set(key, (await db.collection(GroupCollection).doc(key).get()).data());
    return names.get(key);
  };
  const choices: UnsubscribeChoice[] = [];
  for (const s of unique) {
    const groupKey = String(s.data['groupKey'] ?? '');
    const group = await groupOf(groupKey);
    const name = (typeof group?.['name'] === 'string' && group['name']) || String(s.data['groupName'] ?? '') || 'Newsletter';
    const owner = group?.['parentModelType'] === 'group' ? await groupOf(String(group['parentKey'] ?? '')) : undefined;
    const ownerName = typeof owner?.['name'] === 'string' ? owner['name'] : '';
    choices.push({
      key: s.key,
      label: ownerName && ownerName !== name ? `${name} (${ownerName})` : name,
      linked: groupKey === linkedGroupKey,
    });
  }
  return choices.sort((a, b) => Number(b.linked) - Number(a.linked));
}

interface LeaveRequest { tenantId?: unknown; subscriptionKey?: unknown }

export const leaveNewsletter = onSecureCall('leaveNewsletter',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<LeaveRequest>): Promise<{ ok: true }> => {
    const CF_NAME = 'leaveNewsletter';
    checkAppCheckToken(request as never, CF_NAME);
    checkAuthentication(request as never, CF_NAME);
    const { tenantId, subscriptionKey } = request.data ?? {};
    if (typeof tenantId !== 'string' || !tenantId) throw new HttpsError('invalid-argument', 'tenantId is required.');
    if (typeof subscriptionKey !== 'string' || !subscriptionKey) throw new HttpsError('invalid-argument', 'subscriptionKey is required.');

    const db = getFirestore();
    // roles from the users doc: role claims are never minted
    const viewer = await loadViewer(db, request.auth?.uid ?? '', tenantId);
    if (!viewer) throw new HttpsError('permission-denied', 'Caller does not belong to this tenant.');

    const snap = await db.collection(NewsletterSubscriptionCollection).doc(subscriptionKey).get();
    const sub = snap.data();
    // a subscription of another tenant is answered exactly like a missing one
    if (!snap.exists || !sub || !((sub['tenants'] ?? []) as string[]).includes(tenantId)) {
      throw new HttpsError('not-found', 'No such subscription.');
    }
    const personKey = String(sub['personKey'] ?? '');
    const groupKey = String(sub['groupKey'] ?? '');

    // the subscriber, or a manager of the newsletter (spec 1.213 §5.2). Not gated by the newsletter block:
    // leaving must always work.
    const allowed = (viewer.personKey !== '' && viewer.personKey === personKey)
      || (groupKey !== '' && await canManage(db, viewer, groupKey));
    if (!allowed) throw new HttpsError('permission-denied', 'Only the subscriber or a manager of the newsletter may end it.');

    await endSubscription(db, tenantId, personKey, groupKey, toStoreDate(new Date()));
    logger.info(`${CF_NAME}: done (tenant ${tenantId})`);
    return { ok: true };
  },
);
