import { randomBytes, createHash } from 'node:crypto';
import { onRequest, HttpsError } from 'firebase-functions/v2/https';
import { callerOriginOf, recordPersistence } from '../security/credential-change';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { buildICS } from './index';
import { computeWindow, filterMyFeed, isCalendarSubscribable, isEventVisibleTo, resolveListId, toPartstat } from './feed.util';
import { isSyntheticLoginEmail } from '@okr/user-util';
import { appBaseUrl } from '../alias/tenant-domains';
import { hash16 } from '../security/counters';
import { originOf, recordServerExport } from '../security/server-export';

import { onSecureCall } from '../_shared/secure-call';
const FEEDS = 'calendarFeeds';

interface FeedDoc { uid: string; personKey: string; tenantId: string; createdAt: string }

/** 32 Zeichen Base62 aus 32 Zufallsbytes — serverseitig, damit die Entropie nie am Client hängt. */
function mintToken(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(randomBytes(32), b => alphabet[b % alphabet.length]).join('');
}

/**
 * Liefert das ICS-Abo-Token des Aufrufers und legt es an, falls keins existiert.
 * `{ regenerate: true }` widerruft das alte und gibt ein neues aus — bestehende Abos
 * hören damit sofort auf zu funktionieren.
 */
export const ensureCalendarFeedToken = onSecureCall('ensureCalendarFeedToken',
  { cors: true, region: 'europe-west6', enforceAppCheck: true },
  async (request): Promise<{ token: string }> => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'Must be authenticated');

    const db = getFirestore();
    const userSnap = await db.collection('users').doc(uid).get();
    if (!userSnap.exists) throw new HttpsError('not-found', 'No user document');
    const user = userSnap.data() as { personKey?: string; tenants?: string[]; isArchived?: boolean };
    if (user.isArchived) throw new HttpsError('permission-denied', 'User is archived');

    const regenerate = (request.data as { regenerate?: boolean } | undefined)?.regenerate === true;

    // Read-then-write must be atomic, or two concurrent `regenerate:true` calls can each read
    // the same `existing` snapshot before either commits and both mint a fresh token — leaving
    // two live tokens for one uid. A transaction closes that race (all reads before all writes).
    const { token, created } = await db.runTransaction(async tx => {
      const existing = await tx.get(db.collection(FEEDS).where('uid', '==', uid));

      if (!regenerate && !existing.empty) {
        return { token: existing.docs[0].id, created: false };
      }

      for (const doc of existing.docs) tx.delete(doc.ref);
      const fresh = mintToken();
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const doc: FeedDoc = {
        uid,
        personKey: user.personKey ?? '',
        tenantId: user.tenants?.[0] ?? '',
        createdAt: `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`,
      };
      tx.set(db.collection(FEEDS).doc(fresh), doc);
      return { token: fresh, created: true };
    });

    // Nur ein Präfix ins Log — das Token selbst ist der Ausweis.
    logger.info('ensureCalendarFeedToken: issued', { uid, regenerate, tokenPrefix: token.slice(0, 6) });
    // spec 1.228 I1: only a newly created token is a new way in (a read of the existing one is not logged)
    if (created) {
      await recordPersistence({
        uid, tenantId: user.tenants?.[0] ?? '', kind: 'calendarFeed', ...callerOriginOf(request), functionName: 'ensureCalendarFeedToken',
      }).catch(() => logger.warn('ensureCalendarFeedToken: persistence not logged'));
    }
    return { token };
  }
);

/**
 * Öffentlicher Abo-Endpunkt. Unauthentifiziert im Firebase-Sinn — das Token IST der Ausweis.
 * Jeder Ablehnungsgrund antwortet mit 404, nie mit 403: der Endpunkt darf nicht bestätigen,
 * dass ein Token gültig ist. Nur eine fehlende `token`- oder `calendar`-Query ist 400.
 *
 *   calendar=my            persönlicher Feed (Abo)
 *   calendar=<k1>,<k2>     Kalender-Feed (Abo)
 *   calendar=e:<okey>      ein einzelner Anlass («Zum Kalender hinzufügen»), ohne Zeitfenster
 *
 * `disposition=attachment` erzwingt einen Download (Desktop); Standard ist `inline`, womit iOS
 * die Kalender-Vorschau mit «Hinzufügen» zeigt und Kalender-Apps ein Abo erkennen.
 */
export const calendarFeed = onRequest(
  { region: 'europe-west6' },
  async (req, res) => {
    const token = (req.query['token'] as string)?.trim();
    const rawCalendar = (req.query['calendar'] as string)?.trim();
    if (!token || !rawCalendar) {
      res.status(400).send('Missing required query parameter: token and calendar');
      return;
    }

    try {
      const db = getFirestore();
      const feedSnap = await db.collection(FEEDS).doc(token).get();
      if (!feedSnap.exists) { res.status(404).send('Not found'); return; }
      const feed = feedSnap.data() as FeedDoc;

      const userSnap = await db.collection('users').doc(feed.uid).get();
      const user = userSnap.data() as { firstName?: string; lastName?: string; loginEmail?: string; isArchived?: boolean; tenants?: string[] } | undefined;
      if (!userSnap.exists || user?.isArchived) { res.status(404).send('Not found'); return; }
      // Tenant-Zugehörigkeit wird bei JEDEM Abruf neu geprüft (nicht nur beim Minten des Tokens):
      // ein Tenant-Entzug muss das Abo sofort beenden, auch wenn der Benutzer selbst nicht
      // archiviert wurde.
      if (!user?.tenants?.includes(feed.tenantId)) { res.status(404).send('Not found'); return; }

      // Mitgliedschaften → erlaubte Kalender. Wird bei JEDEM Abruf neu aufgelöst, damit ein
      // Mitgliedschaftsentzug ohne Zutun wirkt (es gibt keinen zwischengespeicherten Satz).
      // Personen sind tenant-übergreifend geteilt — Nachfilterung auf `tenants`, denn Firestore
      // erlaubt kein zweites array-contains in derselben Query (vgl. public-calevents.ts).
      const memberships = await db.collection('memberships')
        .where('memberKey', '==', feed.personKey)
        .where('memberModelType', '==', 'person')
        .where('isArchived', '==', false)
        .get();
      const orgKeys = memberships.docs
        .filter(d => {
          const t = d.data()['tenants'];
          return Array.isArray(t) && t.includes(feed.tenantId);
        })
        .map(d => {
          const m = d.data() as { orgKey: string; orgModelType: string };
          return `${m.orgModelType}.${m.orgKey}`;
        });

      const calendarsSnap = await db.collection('calendars')
        .where('isArchived', '==', false)
        .where('tenants', 'array-contains', feed.tenantId)
        .get();
      const calendars = calendarsSnap.docs
        .map(d => ({ okey: d.id, ...(d.data() as { owner?: string; title?: string; name?: string; isPublic?: boolean; defaultIsOpen?: boolean }) }));
      const allowedCalendarKeys = calendars.filter(c => orgKeys.includes(c.owner ?? '')).map(c => c.okey);

      const mode: 'my' | 'calendar' | 'event' =
        rawCalendar === 'my' ? 'my' : rawCalendar.startsWith('e:') ? 'event' : 'calendar';
      const requestedKeys = mode === 'calendar'
        ? [...new Set(rawCalendar.split(',').map(k => k.trim()).filter(Boolean))]
        : [];
      const eventOkey = mode === 'event' ? rawCalendar.slice(2).trim() : '';
      if (mode === 'event' && (!eventOkey || eventOkey.includes('/'))) { res.status(404).send('Not found'); return; }

      // Zugangsprüfung für den Kalender-Feed: Mitgliedschaft ODER offener Kalender.
      if (mode === 'calendar') {
        const ok = requestedKeys.length > 0 && requestedKeys.every(k =>
          isCalendarSubscribable(calendars.find(c => c.okey === k), allowedCalendarKeys)
        );
        if (!ok) { res.status(404).send('Not found'); return; }
      }

      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const today = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
      const { from, to } = computeWindow(today);

      // Einladungen des Abonnenten — in beiden Feed-Arten, damit PARTSTAT sich gleich verhält.
      // Auch hier: Personen sind tenant-übergreifend geteilt, also Nachfilterung auf `tenants`.
      const invitationsSnap = await db.collection('invitations')
        .where('inviteeKey', '==', feed.personKey)
        .where('isArchived', '==', false)
        .get();
      const stateByEvent = new Map<string, string>();
      for (const d of invitationsSnap.docs) {
        const data = d.data();
        const t = data['tenants'];
        if (!Array.isArray(t) || !t.includes(feed.tenantId)) continue;
        const inv = data as { caleventKey: string; state: string };
        stateByEvent.set(inv.caleventKey, inv.state);
      }

      const collected = new Map<string, Record<string, unknown>>();
      // Tenant-Nachfilterung: `array-contains-any` auf `calendars` lässt sich nicht mit einem
      // zweiten array-contains auf `tenants` kombinieren (Firestore-Limit), und derselbe
      // Kalender-Key kann von mehreren Tenants geteilt werden. Ohne diesen Filter liest ein
      // Kalender-Feed fremde Tenant-Events mit (vgl. getPublicCalEvents, derselbe Trick).
      const add = (id: string, data: Record<string, unknown>) => {
        const t = data['tenants'];
        if (!Array.isArray(t) || !t.includes(feed.tenantId)) return;
        // Schedule-poll column-header pseudo-events (`columnLabel` set) carry a real `calendars`
        // array and date but are never meant to show in a calendar (see CalEventModel.columnLabel;
        // the client filters them the same way in calevent.store.ts). Applies to BOTH feed modes —
        // the `calendar=<key>` path has no other content filter at all.
        if (typeof data['columnLabel'] === 'string' && data['columnLabel'].length > 0) return;
        if (!collected.has(id)) collected.set(id, { okey: id, ...data });
      };

      if (mode === 'event') {
        const snap = await db.collection('calevents').doc(eventOkey).get();
        const data = snap.data();
        if (!snap.exists || !data || data['isArchived'] === true) { res.status(404).send('Not found'); return; }
        add(snap.id, data);   // Tenant- und columnLabel-Filter wie in den Feeds
        const event = collected.get(snap.id) as { okey: string; calendars?: string[]; responsiblePersons?: { key: string }[] } | undefined;
        if (!event || !isEventVisibleTo(event, {
          calendars, allowedCalendarKeys, personKey: feed.personKey, invitedEventKeys: [...stateByEvent.keys()],
        })) { res.status(404).send('Not found'); return; }
      }

      const base = db.collection('calevents')
        .where('isArchived', '==', false)
        .where('startDate', '>=', from)
        .where('startDate', '<=', to);

      if (mode === 'event') {
        // oben bereits geladen und geprüft
      } else if (mode === 'calendar') {
        const chunks: string[][] = [];
        for (let i = 0; i < requestedKeys.length; i += 30) chunks.push(requestedKeys.slice(i, i + 30));
        for (const chunk of chunks) {
          const snap = await base.where('calendars', 'array-contains-any', chunk).get();
          for (const d of snap.docs) add(d.id, d.data());
        }
      } else {
        if (allowedCalendarKeys.length > 0) {
          const chunks: string[][] = [];
          for (let i = 0; i < allowedCalendarKeys.length; i += 30) chunks.push(allowedCalendarKeys.slice(i, i + 30));
          for (const chunk of chunks) {
            const snap = await base.where('calendars', 'array-contains-any', chunk).get();
            for (const d of snap.docs) add(d.id, d.data());
          }
        }
        // Persönliche Anlässe sind per Definition die ohne Kalender. `responsiblePersons` ist ein
        // Array von Objekten (AvatarInfo[]) — `array-contains` kann nicht auf `.key` matchen. Also
        // Gleichheitsabfrage auf das leere Array, tenant-gescoped; die Organisator-/Eingeladen-Prüfung
        // erledigt `filterMyFeed` danach im Speicher.
        const personalSnap = await base
          .where('calendars', '==', [])
          .where('tenants', 'array-contains', feed.tenantId)
          .get();
        for (const d of personalSnap.docs) add(d.id, d.data());
      }

      let events = [...collected.values()] as never[];
      if (mode === 'my') {
        events = filterMyFeed(events as never, {
          allowedCalendarKeys,
          personKey: feed.personKey,
          invitedEventKeys: [...stateByEvent.keys()],
        }) as never[];
      }

      const calendarName = mode === 'my' || mode === 'event'
        ? 'Mein Kalender'
        : requestedKeys.map(k => { const c = calendars.find(x => x.okey === k); return c?.title || c?.name || k; }).join(', ');

      // `appDomain` is not uniformly maintained across tenants (apex vs. app-prefixed forms) —
      // `appBaseUrl` normalises that (see tenant-domains.ts). It throws when a tenant has no
      // `appDomain` at all; degrade to "no deep link" rather than failing the whole feed.
      const appOrigin = await appBaseUrl(feed.tenantId).catch(() => undefined);

      const ics = buildICS(calendarName, events, {
        appOrigin,
        listIdFor: (e) => mode === 'event'
          ? resolveListId(e as never, e.calendars?.length ? 'calendar' : 'my', e.calendars ?? [])
          : resolveListId(e as never, mode, requestedKeys),
        // a Benutzername account's login address is synthetic, not a mailable attendee (spec 1.71 §7)
        attendee: user?.loginEmail && !isSyntheticLoginEmail(user.loginEmail)
          ? { cn: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(), email: user.loginEmail }
          : undefined,
        partstatFor: (e) => toPartstat(stateByEvent.get((e as { okey: string }).okey)),
      });

      // DTSTAMP trägt die Sekunde des Requests in JEDEM VEVENT (siehe buildICS) — über den
      // Rohtext gehasht würde sich der ETag bei jedem Poll ändern und der 304-Pfad nie greifen.
      // Für den ETag daher eine DTSTAMP-freie Projektion hashen; der ausgelieferte Body behält
      // DTSTAMP unverändert (RFC 5545 verlangt es).
      const cacheableIcs = ics.replace(/^DTSTAMP:.*$/gm, '');
      const etag = `"${createHash('sha1').update(cacheableIcs).digest('hex')}"`;
      res.set('ETag', etag);
      // spec 1.228 §4.4: a 200 and a 304 alike are a served poll; once per user and hour (onceKey)
      await recordServerExport({
        uid: feed.uid, tenantId: feed.tenantId, kind: 'ics', feature: 'calendarFeed', pii: false, rows: events.length,
        ...originOf(req), functionName: 'calendarFeed', onceKey: `ics_${hash16(feed.uid)}`,
      });
      // Vor dem 304-Pfad setzen: eine 304-Antwort muss dieselben Caching-Header tragen wie ihr
      // 200-Gegenstück (RFC 7232 §4.1).
      res.set('Cache-Control', 'private, max-age=900');

      const ifNoneMatch = req.headers['if-none-match'];
      if (typeof ifNoneMatch === 'string') {
        // Mehrere kommagetrennte Werte und ein optionales `W/`-Präfix (weak validator) sind laut
        // RFC 7232 §3.2 gültig — ein strikter `===`-Vergleich würde beides verpassen.
        const candidates = ifNoneMatch.split(',').map(v => v.trim().replace(/^W\//, ''));
        if (candidates.includes(etag)) { res.status(304).end(); return; }
      }

      logger.info('calendarFeed: served', { mode, count: events.length, tokenPrefix: token.slice(0, 6) });
      res.set('Content-Type', 'text/calendar; charset=utf-8');
      // `inline`, nicht `attachment` — genau das macht aus dem Download ein Abo, und auf iOS
      // aus einem Anlass die Kalender-Vorschau. Nur der Desktop-Download fragt `attachment` an.
      const disposition = req.query['disposition'] === 'attachment' ? 'attachment' : 'inline';
      const filename = mode === 'event' ? 'event.ics' : 'calendar.ics';
      res.set('Content-Disposition', `${disposition}; filename="${filename}"`);
      res.send(ics);
    } catch (err) {
      // Nur ein Präfix ins Log — das Token selbst ist der Ausweis. Echte Fehler sind 500;
      // jede Autorisierungsablehnung oben bleibt ein bares 404 (return vor diesem catch).
      // `err` wird redigiert: die erste Firestore-Operation im try-Block liest das Token-Dokument
      // per Pfad (`calendarFeeds/<token>`), und Firestore-Fehlermeldungen betten den vollen
      // Dokumentpfad häufig ein — ein rohes `err` würde das Bearer-Token also doch ins Log
      // durchreichen, trotz `tokenPrefix`.
      const safe = err instanceof Error ? err.message.split(token).join('<redacted>') : String(err).split(token).join('<redacted>');
      logger.error('calendarFeed: failed', { tokenPrefix: token.slice(0, 6), err: safe });
      // Falls der Fehler erst beim Senden der Antwort auftrat (z. B. Client-Disconnect nach
      // res.send/res.status(304).end()), sind Header bereits raus — ein zweiter res.status(...)
      // würde ERR_HTTP_HEADERS_SENT werfen. Der Fehler ist oben bereits geloggt.
      if (res.headersSent) return;
      res.status(500).send('Internal error');
    }
  }
);
