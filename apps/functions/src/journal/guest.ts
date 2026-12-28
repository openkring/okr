import { randomBytes, randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions/v2';
import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { FieldValue, Firestore, getFirestore, Timestamp } from 'firebase-admin/firestore';

import {
  AddressCollection, AddressModel, AvatarCollection, AvatarInfo, JournalChange, JournalChangeCollection, JournalCollection, JournalCommentCollection, JournalFootprintCollection, JournalGuestLink,
  JournalGuestLinksDoc, JournalGuestSeqDoc, JournalImageCollection, JournalPrivateCollection, JournalReactionCollection,
  JournalSectionCollection, JournalTrackCollection, PersonCollection, UserCollection,
} from '@okr/shared-models';
import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';
import { acceptRecord, findGuestLink, guestChangeRecord, guestLinkState, isPlainName, likeKey, parseParentKey, reactionKey } from '@okr/travel-journal-util';

import { IMGIX_PRIVATE_HOST, signImgixUrl, imgixPrivateToken } from '../_storage/imgix-sign';
import { privateBucket } from '../_storage/private-bucket';
import { tenantLinks } from '../calendar/deliver';
import { avatarDocIds } from '../vcard/record';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import { windowExpiry } from '../video/video-sign.util';
import {
  applyInvite, applyLeave, applyManage, avatarPathOf, clipReadUrl, guestPortraitAllowed, deliveryFor, feedbackIndex, FeedbackKind, feedbackTarget, guestPlanOf, GuestSection, guestReactionWrite, guestRoute, guestSectionFeedback, guestSectionsOf,
  footprintContent, GuestTrack, guestTrackOf, guestVideoClips, publishedGuestFootprints, wantsRoute, GuestRequest, GuestRequestError, mayDeleteComment, memberName, newLinkCode, parseGuestRequest, parseGuestEmail, peopleKeys,
} from './guest.logic';
import { isJournalKey } from './apply-journal-change.logic';
import { createGuestPerson, discardGuestPerson, findGuestPerson, findLinkedGuest, isShutOutEmail, queueInviteMail, releaseGuestPerson } from './guest-invite';
import { GUEST_INVITES_PER_JOURNAL_PER_DAY, INVITES_PER_AUTHOR_PER_DAY, INVITES_PER_GUEST_PER_DAY, isLivePerson, isReleasedGuest, parseInvite } from './guest-invite.logic';
import { mayReuseByEmail } from '../calendar/invite-guest.logic';
import { checkRateLimit } from '../publicApi/rateLimit';
import { clientIpOf } from '../security/geo';
import { addGroupGuests } from './guest-group';
import { checkGuestPages, guestExtras, openGuestPage } from './guest-page';
import { contentMark } from './guest-mark.logic';
import { deleteGuestHistory, reportVisit } from './guest-visit';
import { requireJournalAuthor } from './journal-auth';
import { checkNotice, checkNoticeGuests } from './notify.logic';
import { NOTICE_BANNER_PARAMS } from './journal-mail';
import { NoticeFrame, NoticeTooSoon, previewNotice, renderNotice, sendNotice } from './notify';

import { onSecureCall } from '../_shared/secure-call';
import { icebergsOfTenant } from '../iceberg';
const REGION = 'europe-west6';
/** europe-west6 has no CPU quota left (memory «functions deploy CPU quota»): small and few instances. */
const SMALL = { region: REGION, cpu: 'gcf_gen1' as const, memory: '256MiB' as const, maxInstances: 2 };

type Data = Record<string, unknown>;
export const privateDoc = (db: Firestore, jk: string, doc: string) => db.doc(`${JournalCollection}/${jk}/${JournalPrivateCollection}/${doc}`);
export const sub = (db: Firestore, jk: string, collection: string) => db.collection(`${JournalCollection}/${jk}/${collection}`);
export const linksOf = (data: Data | undefined): JournalGuestLink[] => (Array.isArray(data?.['links']) ? (data['links'] as JournalGuestLink[]) : []);

/** The person document, only when the person belongs to the tenant (a link never reaches other tenants' persons). */
async function personInTenant(db: Firestore, personKey: string, tenants: string[]): Promise<Data | undefined> {
  const person = (await db.collection(PersonCollection).doc(personKey).get()).data();
  const personTenants = Array.isArray(person?.['tenants']) ? (person['tenants'] as string[]) : [];
  return person && tenants.some((t) => personTenants.includes(t)) ? person : undefined;
}

interface GuestContext { journal: Data; tenants: string[]; link: JournalGuestLink; authors: AvatarInfo[]; guests: { person: AvatarInfo }[]; name: string }

/** The journal, the caller's link and their display name — or an HttpsError for a refused link. */
async function guestContext(db: Firestore, req: GuestRequest): Promise<GuestContext> {
  const [journalSnap, linksSnap] = await Promise.all([db.collection(JournalCollection).doc(req.journalKey).get(), privateDoc(db, req.journalKey, JournalGuestLinksDoc).get()]);
  const journal = journalSnap.data();
  if (!journal || journal['isArchived'] === true) throw new HttpsError('not-found', 'journal');
  const link = findGuestLink(linksOf(linksSnap.data()), req.code);
  const state = guestLinkState(link, new Date().toISOString());
  if (!link || state !== 'ok') throw new HttpsError('permission-denied', `link-${state}`);
  const authors = Array.isArray(journal['authors']) ? (journal['authors'] as AvatarInfo[]) : [];
  const guests = Array.isArray(journal['guests']) ? (journal['guests'] as { person: AvatarInfo }[]) : [];
  const tenants = Array.isArray(journal['tenants']) ? (journal['tenants'] as string[]) : [];
  let name = memberName(link.personKey, authors, guests);
  if (!name) {
    // the iPad's guest record may still be on its way: the person's own name meanwhile (same tenant only)
    const person = await personInTenant(db, link.personKey, tenants);
    name = `${String(person?.['firstName'] ?? '')} ${String(person?.['lastName'] ?? '')}`.trim();
  }
  return { journal, tenants, link, authors, guests, name };
}

/** Appends a guest's change record: next seq of the guest device, server clock; the trigger materialises it. */
async function appendGuestRecord(db: Firestore, jk: string, ctx: GuestContext, entity: 'comment' | 'reaction', entityKey: string, op: 'create' | 'archive', fields: Data): Promise<void> {
  const seqRef = privateDoc(db, jk, JournalGuestSeqDoc);
  const pk = ctx.link.personKey;
  await db.runTransaction(async (tx) => {
    const seq = Number((await tx.get(seqRef)).data()?.[pk] ?? 0) + 1;
    const record = guestChangeRecord({ id: randomUUID(), journalKey: jk, personKey: pk, entity, entityKey, op, fields, seq, nowMs: Date.now() });
    tx.set(seqRef, { [pk]: seq }, { merge: true });
    tx.create(db.collection(JournalChangeCollection).doc(record.id), { ...record, tenants: ctx.tenants, uploadedAt: FieldValue.serverTimestamp() });
  });
}

/**
 * The footprint of a guest's comment or reaction on a section or image (decision 5), or failed-precondition: the parent
 * must be shown by a guest-visible section of a live, published footprint of this journal, with its switch on.
 */
async function requireFeedbackTarget(db: Firestore, jk: string, parentKey: string, kind: FeedbackKind, checkSwitch = true): Promise<string> {
  const [footprints, sections] = await Promise.all([
    sub(db, jk, JournalFootprintCollection).where('publishState', '==', 'published').get(),
    sub(db, jk, JournalSectionCollection).get(),
  ]);
  const sectionDocs = sections.docs.map((d) => ({ id: d.id, data: d.data() }));
  const published = new Map<string, GuestSection[]>(footprints.docs.filter((f) => f.data()['isArchived'] !== true).map((f) => {
    const order = Array.isArray(f.data()['sections']) ? (f.data()['sections'] as string[]) : [];
    return [f.id, guestSectionsOf(sectionDocs, f.id, order)];
  }));
  const footprintKey = feedbackTarget(parentKey, kind, published, checkSwitch);
  if (!footprintKey) throw new HttpsError('failed-precondition', 'parent');
  return footprintKey;
}

/**
 * Switches the guest's emoji reaction on or off: one transaction reads the guest seq and every record of the reaction's key
 * (the materialised doc may lag behind the trigger), then appends `create` while the reaction is unknown, else `set` with
 * the first `createdAt` (`guestReactionWrite`). Removing a reaction the guest never made writes nothing.
 */
async function appendGuestReaction(db: Firestore, jk: string, ctx: GuestContext, parentKey: string, footprintKey: string, emoji: string, active: boolean): Promise<void> {
  const parent = parseParentKey(parentKey);
  const pk = ctx.link.personKey;
  const key = parent && reactionKey(parent, pk, emoji);
  if (!parent || !key) throw new HttpsError('invalid-argument', 'emoji');
  const seqRef = privateDoc(db, jk, JournalGuestSeqDoc);
  const ofKey = db.collection(JournalChangeCollection).where('journalKey', '==', jk).where('entity', '==', 'reaction').where('entityKey', '==', key);
  await db.runTransaction(async (tx) => {
    const [seqSnap, recordSnaps] = await Promise.all([tx.get(seqRef), tx.get(ofKey)]);
    // as the trigger reads them: a clock more than 24 h ahead of its upload is dropped (a record still pending its timestamp counts as now)
    const records = recordSnaps.docs.map((d) => d.data() as JournalChange)
      .filter((r) => acceptRecord(r, (r.uploadedAt as unknown as Timestamp | undefined)?.toMillis?.() ?? Date.now()));
    const write = guestReactionWrite(records, parent, footprintKey, pk, emoji, active, new Date().toISOString());
    if (!write) return;
    const seq = Number(seqSnap.data()?.[pk] ?? 0) + 1;
    const record = guestChangeRecord({ id: randomUUID(), journalKey: jk, personKey: pk, entity: 'reaction', entityKey: write.entityKey, op: write.op, fields: write.fields, seq, nowMs: Date.now() });
    tx.set(seqRef, { [pk]: seq }, { merge: true });
    tx.create(db.collection(JournalChangeCollection).doc(record.id), { ...record, tenants: ctx.tenants, uploadedAt: FieldValue.serverTimestamp() });
  });
}

async function requirePublished(db: Firestore, jk: string, footprintKey: string): Promise<void> {
  const fp = (await sub(db, jk, JournalFootprintCollection).doc(footprintKey).get()).data();
  if (!fp || fp['isArchived'] === true || fp['publishState'] !== 'published') throw new HttpsError('failed-precondition', 'footprint');
}

/**
 * Everything a guest sees: published footprints with their CMS sections, photo and clip URLs (signed, 6 h), likes, comments;
 * a track section's track (allow-listed copy, photos signed) and, when a map section shows it, the journal route (phase 5).
 */
async function guestView(db: Firestore, jk: string, ctx: GuestContext): Promise<Data> {
  const [footprints, sectionSnaps, images, comments, reactions, person] = await Promise.all([
    sub(db, jk, JournalFootprintCollection).where('publishState', '==', 'published').get(),
    sub(db, jk, JournalSectionCollection).get(),
    sub(db, jk, JournalImageCollection).get(),
    sub(db, jk, JournalCommentCollection).get(),
    sub(db, jk, JournalReactionCollection).get(),
    db.collection(PersonCollection).doc(ctx.link.personKey).get(),
  ]);
  const live = <T extends { data: () => Data }>(docs: T[]) => docs.filter((d) => d.data()['isArchived'] !== true);
  const expires = Math.floor(windowExpiry(Date.now()) / 1000);
  const token = imgixPrivateToken.value();
  const imageById = new Map(live(images.docs).map((d) => [d.id, d.data()]));
  const name = (personKey: string) => memberName(personKey, ctx.authors, ctx.guests) || (personKey === ctx.link.personKey ? ctx.name : '');
  const pk = ctx.link.personKey;
  const sectionDocs = sectionSnaps.docs.map((d) => ({ id: d.id, data: d.data() }));

  const sign = (path: string, w: number) => signImgixUrl(IMGIX_PRIVATE_HOST, token, path, { w, auto: 'format', expires });
  // a browser GIF (animPath): served as GIF, so it stays animated everywhere (auto=format would send AVIF to Safari)
  const shown = (image: Record<string, unknown> | undefined, w: number) => {
    const anim = image?.['animPath'];
    return typeof anim === 'string' && anim !== ''
      ? signImgixUrl(IMGIX_PRIVATE_HOST, token, anim, { w, expires })
      : sign(String(image?.['path2048']), w);
  };
  const published = publishedGuestFootprints(footprints.docs.map((d) => ({ id: d.id, data: d.data() })), sectionDocs);
  // the writers' and commenters' profile photos (1.234): storage paths from `avatars` only, no person doc is read
  const tenantId = ctx.tenants[0] ?? '';
  const firstAuthor = (sections: GuestSection[]) => sections.find((s) => s.authorKey)?.authorKey ?? ctx.authors[0]?.key ?? '';
  const avatarKeys = [...new Set([
    ...published.flatMap((p) => [firstAuthor(p.sections), ...p.sections.map((s) => s.authorKey)]),
    ...live(comments.docs).map((c) => String(c.data()['authorKey'] ?? '')),
  ].filter((k) => isJournalKey(k)))];
  // a photo only where the person's usageImages declaration allows the public (privacy-model skill)
  const [avatarSnaps, personSnaps] = avatarKeys.length
    ? await Promise.all([
      db.getAll(...avatarKeys.flatMap((k) => avatarDocIds(tenantId, 'person', k)).map((id) => db.collection(AvatarCollection).doc(id))),
      db.getAll(...avatarKeys.map((k) => db.collection(PersonCollection).doc(k))),
    ])
    : [[], []];
  const portraitKeys = new Set(personSnaps.filter((p) => guestPortraitAllowed(p.data())).map((p) => p.id));
  const avatarDocs = new Map(avatarSnaps.filter((s) => s.exists).map((s) => [s.id, s.data() as { storagePath?: unknown; isArchived?: unknown }]));
  const avatarOf = (personKey: string) => (portraitKeys.has(personKey) ? avatarPathOf(avatarDocs, tenantId, personKey) : '');
  // per section and image (1.154 phase 4): from the materialised docs only; no person keys reach the guest
  const feedback = feedbackIndex(comments.docs.map((d) => ({ id: d.id, data: d.data() })), reactions.docs.map((d) => ({ id: d.id, data: d.data() })), pk, name, avatarOf);
  const allSections = published.flatMap((p) => p.sections);
  // only the tracks a guest-visible section of a published footprint refers to (phase 5, decision 1)
  const trackKeys = [...new Set(allSections.flatMap((s) => (s.trackKey ? [s.trackKey] : [])))];
  const trackSnaps = await Promise.all(trackKeys.map((key) => sub(db, jk, JournalTrackCollection).doc(key).get()));
  const tracks = new Map<string, GuestTrack>();
  trackSnaps.forEach((snap, i) => {
    const track = guestTrackOf(snap.data(), imageById, sign);
    if (track) tracks.set(trackKeys[i], track);
  });
  // the journal route once per view (decision 5): photo positions of published footprints only (Review Focus 4)
  const route = wantsRoute(allSections)
    ? guestRoute([...allSections.flatMap((s) => s.imageKeys), ...[...tracks.values()].flatMap((t) => t.photos.map((p) => p.imageKey))], imageById)
    : undefined;

  const unsorted = await Promise.all(published.map(async ({ footprint: f, sections: guestSections }) => {
    const fp = f.data;
    const parentKey = `page.${f.id}`;
    // clips known to have no file yet, for the content mark; a failed check says nothing about the file
    const missingClips = new Set<string>();
    const signing = guestSections.map(async (section) => {
      const photos = section.imageKeys.map((key) => ({ key, image: imageById.get(key) })).filter((x) => x.image && x.image['path2048'])
        .map(({ key, image }) => ({
          key, width: image?.['width'], height: image?.['height'], latitude: image?.['latitude'], longitude: image?.['longitude'], takenAt: image?.['takenAt'],
          url: shown(image, 1600),
          thumb: sign(String(image?.['path400']), 400),
        }));
      const clips = guestVideoClips(section.clipKeys, imageById, ctx.tenants[0] ?? '', jk);
      const signed = await Promise.all(clips.map(async (clip) => {
        try {
          const url = await clipReadUrl(privateBucket().file(clip.objectPath), expires * 1000);
          if (url === '') missingClips.add(clip.key);
          return {
            key: clip.key, width: clip.width, height: clip.height, durationSec: clip.durationSec,
            poster: clip.posterPath ? sign(clip.posterPath, 1600) : '',
            url,
          };
        } catch (error) {
          logger.warn('journalGuest: clip not signed', { journalKey: jk, imageKey: clip.key, error: error instanceof Error ? error.message : 'unknown' });
          return undefined;
        }
      }));
      const videos = signed.filter((v) => v !== undefined);
      const track = section.trackKey ? tracks.get(section.trackKey) : undefined;
      // GuestSectionView: no author key, no other person data — only the author's display name from the journal lists
      return {
        key: section.key, type: section.type, title: section.title, html: section.html, properties: section.properties,
        authorName: name(section.authorKey), authorAvatar: avatarOf(section.authorKey), photos, videos, ...guestSectionFeedback(section, feedback), ...(track ? { track } : {}),
      };
    });
    const sections = await Promise.all(signing);
    const likes = live(reactions.docs).filter((r) => r.data()['parentKey'] === parentKey).map((r) => String(r.data()['personKey']));
    const footprintComments = live(comments.docs).filter((c) => c.data()['parentKey'] === parentKey)
      .map((c) => ({
        key: c.id, authorName: name(String(c.data()['authorKey'] ?? '')) || String(c.data()['authorName'] ?? ''), authorAvatar: avatarOf(String(c.data()['authorKey'] ?? '')),
        text: String(c.data()['description'] ?? ''), createdAt: String(c.data()['creationDateTime'] ?? ''), mine: c.data()['authorKey'] === pk,
      }))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    return {
      // for the guest's «new» and «changed» badges (1.243): the page sends it back with `visit`
      mark: contentMark(footprintContent(fp, guestSections, imageById, ctx.tenants[0] ?? '', jk, tracks, missingClips)),
      key: f.id, title: fp['title'] ?? '', placeName: fp['placeName'] ?? '', date: fp['date'] ?? '', time: fp['time'] ?? '',
      latitude: fp['latitude'], longitude: fp['longitude'], weather: fp['weather'], transport: fp['transport'], plannedStopKey: typeof fp['plannedStopKey'] === 'string' && fp['plannedStopKey'] ? fp['plannedStopKey'] : undefined, authorAvatar: avatarOf(firstAuthor(guestSections)), sections, likes: likes.length, liked: likes.includes(pk), comments: footprintComments,
      // backward compatibility for this release: a guest page cached from before 1.154 reads `fp.blocks.flatMap(…)`
      blocks: [],
    };
  }));
  const result = unsorted.sort((a, b) => (`${a.date}${a.time}` < `${b.date}${b.time}` ? -1 : 1));

  // the trip plan (1.234): sent whenever it has stops; a stop counts as visited only through a published footprint
  const plan = guestPlanOf(ctx.journal['plan'], published.map((p) => ({ plannedStopKey: typeof p.footprint.data['plannedStopKey'] === 'string' ? p.footprint.data['plannedStopKey'] : undefined })));

  const delivery = (person.data()?.['newsDelivery'] as unknown[] | undefined) ?? undefined;
  // a stored 'signal' from before the Signal channel was retired counts as email
  const channel = Array.isArray(delivery) ? (delivery.includes('email') || delivery.includes('signal') ? 'email' : 'none') : 'email';
  return {
    // startDate: the guest's «Tag N» counts from the same first day as the authors' (travelStartDate)
    journal: { key: jk, title: ctx.journal['title'] ?? '', subTitle: ctx.journal['subTitle'] ?? '', startDate: ctx.journal['startDate'] ?? '' },
    me: { personKey: pk, name: ctx.name, channel, muted: !!ctx.link.mutedAt, expiresAt: ctx.link.expiresAt ?? '' },
    footprints: result,
    ...(route ? { route } : {}),
    ...(plan.length > 0 ? { plan } : {}),
  };
}

/**
 * Gives a live person of the tenant a link that works (`applyInvite`), a new one with the end date `expiresAt` if given;
 * undefined for any other person. The person is read with the links: a `release` still running after a removal may have
 * archived it just now.
 */
function linkGuest(db: Firestore, journalKey: string, tenantId: string, guestKey: string, expiresAt?: string): Promise<JournalGuestLink | undefined> {
  const ref = privateDoc(db, journalKey, JournalGuestLinksDoc);
  return db.runTransaction(async (tx) => {
    const [linksSnap, personSnap] = await tx.getAll(ref, db.collection(PersonCollection).doc(guestKey));
    if (!isLivePerson(personSnap.data(), tenantId)) return undefined;
    const now = new Date().toISOString();
    const newCode = () => newLinkCode(() => randomBytes(16).toString('hex'));
    let result = applyInvite(linksOf(linksSnap.data()), guestKey, now, newCode);
    if (expiresAt) result = applyManage(result.links, 'expiry', guestKey, now, newCode, expiresAt);
    tx.set(ref, { links: result.links, tenants: [tenantId] }, { merge: true });
    return result.link;
  });
}

/** Makes a small guest person and its link. */
async function linkNewGuest(
  db: Firestore, journalKey: string, tenantId: string, invite: { email: string; firstName: string; lastName: string }, expiresAt?: string,
): Promise<JournalGuestLink> {
  const guestKey = await createGuestPerson(db, invite.firstName, invite.lastName, invite.email, tenantId);
  let link: JournalGuestLink | undefined;
  try {
    link = await linkGuest(db, journalKey, tenantId, guestKey, expiresAt);
  } finally {
    // a person made here without a link would never be released: archive it again
    if (!link) await discardGuestPerson(db, journalKey, guestKey, tenantId);
  }
  if (!link) throw new HttpsError('internal', 'no link');
  return link;
}

/**
 * A guest invites another person by email and name (1.243). Anybody with a link can call this, so it gives less than an
 * author's invite: few per day, for each guest and for the journal (fails closed: it sends mail); a known person of the
 * tenant is never reused; the new link ends when the inviting guest's does; the link goes out by mail only. A guest of
 * this journal with that email gets the link once more, but one who is blocked, has left or whose link ran out is
 * refused: only an author lets them in again.
 */
async function inviteByGuest(db: Firestore, journalKey: string, ctx: GuestContext, data: unknown): Promise<void> {
  const invite = parseInvite(data);
  // the names go into mails in the journal's name, now and when the new guest invites somebody: no links in them
  if (!invite || !isPlainName(invite.firstName) || !isPlainName(invite.lastName)) throw new HttpsError('invalid-argument', 'invite');
  const tenantId = ctx.tenants[0] ?? '';
  if (!tenantId) throw new HttpsError('failed-precondition', 'tenant');
  const day = { windowMs: 86_400_000, failClosed: true };
  for (const [bucket, key, limit] of [
    ['journalGuestInvite', `${journalKey}_${ctx.link.personKey}`, INVITES_PER_GUEST_PER_DAY],
    ['journalGuestInvites', journalKey, GUEST_INVITES_PER_JOURNAL_PER_DAY],
  ] as const) {
    const result = await checkRateLimit(bucket, key, { ...day, limit });
    if (!result.allowed) throw new HttpsError('resource-exhausted', result.unavailable ? 'invite-unavailable' : 'invite-limit');
  }
  const linked = await findLinkedGuest(db, journalKey, invite.typed, tenantId);
  let link: JournalGuestLink | undefined;
  if (linked) {
    const now = new Date().toISOString();
    link = linksOf((await privateDoc(db, journalKey, JournalGuestLinksDoc).get()).data())
      .find((l) => l.personKey === linked && guestLinkState(l, now) === 'ok');
    if (!link) throw new HttpsError('failed-precondition', 'invite-refused');
  } else {
    // a removed guest is archived, so `findLinkedGuest` misses them
    if (await isShutOutEmail(db, journalKey, invite.email)) throw new HttpsError('failed-precondition', 'invite-refused');
    link = await linkNewGuest(db, journalKey, tenantId, invite, ctx.link.expiresAt);
  }
  const { appUrl } = await tenantLinks(tenantId);
  await queueInviteMail(db, {
    journalKey, tenantId, to: invite.email, link: `${appUrl}/g/${journalKey}/${link.linkCode}`,
    journalTitle: String(ctx.journal['title'] ?? ''), authorName: ctx.name,
  });
  logger.info(`journalGuest: a guest invited another one to ${journalKey}`);
}

/**
 * Everything a guest does (spec 1.113 §7, plans 7, 8): no account, the link code is the credential. Actions:
 * view, comment (on a section or image; without `parentKey` an old footprint comment), deleteComment (own only), react and
 * unreact (an emoji on a section or image), like and unlike (old footprint likes, decision 10), settings (delivery channel),
 * mute, unmute, leave (the guest ends their own link), invite (another person gets a link by email, `inviteByGuest`), visit and open (who opened the journal and which footprint, for the authors; spec 1.242; `visit` takes the
 * content marks of `view` and answers which footprints are new or changed, spec 1.243), page (an internal page of the
 * journal's list `guestPageUrls`, spec 1.243; `view` also carries the footer, the titles of these pages and whether there is an album). A comment or reaction is refused unless its parent is in a published footprint of this journal with its
 * switch on (decision 5). App Check enforced.
 */
export const journalGuest = onSecureCall('journalGuest',
  // the Sentry address: a broken footer is reported from here (`reportFooterFault`)
  { ...SMALL, enforceAppCheck: true, cors: true, secrets: [imgixPrivateToken, 'SENTRY_FUNCTIONS_DSN'] },
  async (request: CallableRequest<unknown>): Promise<Data> => {
    checkAppCheckToken(request as never, 'journalGuest');
    let req: GuestRequest;
    try {
      req = parseGuestRequest(request.data);
    } catch (error) {
      if (error instanceof GuestRequestError) throw new HttpsError('invalid-argument', error.message);
      throw error;
    }
    const db = getFirestore();
    const ctx = await guestContext(db, req);
    const pk = ctx.link.personKey;
    switch (req.action) {
      case 'view': {
        const [view, extras] = await Promise.all([guestView(db, req.journalKey, ctx), guestExtras(db, req.journalKey, ctx.journal, ctx.tenants[0] ?? '')]);
        return { ...view, ...extras };
      }
      case 'page':
        return { page: await openGuestPage(db, req.journalKey, ctx.journal, ctx.tenants[0] ?? '', req.pageKey as string) };
      case 'icebergs':
        // the «Eisberge» layer of the guest map: the icebergs of the journal's tenant (spec 2.122)
        return icebergsOfTenant(db, ctx.tenants[0] ?? '') as unknown as Data;
      case 'comment': {
        if (req.parentKey) {
          const footprintKey = await requireFeedbackTarget(db, req.journalKey, req.parentKey, 'comment');
          await appendGuestRecord(db, req.journalKey, ctx, 'comment', randomUUID(), 'create',
            { parentKey: req.parentKey, footprintKey, text: req.text, authorName: ctx.name, createdAt: new Date().toISOString() });
          return { ok: true };
        }
        // an old footprint comment (decision 10: one more release for cached clients)
        await requirePublished(db, req.journalKey, req.footprintKey as string);
        await appendGuestRecord(db, req.journalKey, ctx, 'comment', randomUUID(), 'create',
          { footprintKey: req.footprintKey, text: req.text, authorName: ctx.name, createdAt: new Date().toISOString() });
        return { ok: true };
      }
      case 'react':
      case 'unreact': {
        const footprintKey = await requireFeedbackTarget(db, req.journalKey, req.parentKey as string, 'reaction', req.action === 'react');
        await appendGuestReaction(db, req.journalKey, ctx, req.parentKey as string, footprintKey, req.emoji as string, req.action === 'react');
        return { ok: true };
      }
      case 'deleteComment': {
        // only the guest's own comment: its materialised document names the author
        const comment = (await sub(db, req.journalKey, JournalCommentCollection).doc(req.commentKey as string).get()).data();
        if (!mayDeleteComment(comment, pk)) throw new HttpsError('permission-denied', 'comment');
        await appendGuestRecord(db, req.journalKey, ctx, 'comment', req.commentKey as string, 'archive', {});
        return { ok: true };
      }
      case 'like':
      case 'unlike':
        await requirePublished(db, req.journalKey, req.footprintKey as string);
        await appendGuestRecord(db, req.journalKey, ctx, 'reaction', likeKey(req.footprintKey as string, pk), req.action === 'like' ? 'create' : 'archive',
          req.action === 'like' ? { footprintKey: req.footprintKey, type: 'like', createdAt: new Date().toISOString() } : {});
        return { ok: true };
      case 'settings':
        if (!(await personInTenant(db, pk, ctx.tenants))) throw new HttpsError('failed-precondition', 'person');
        await db.collection(PersonCollection).doc(pk).set({ newsDelivery: deliveryFor(req.channel ?? 'email') }, { merge: true });
        return { ok: true };
      case 'mute':
      case 'unmute': {
        const ref = privateDoc(db, req.journalKey, JournalGuestLinksDoc);
        await db.runTransaction(async (tx) => {
          const links = linksOf((await tx.get(ref)).data()).map((l) => {
            if (l.linkCode !== req.code) return l;
            const next = { ...l };
            if (req.action === 'mute') next.mutedAt = next.mutedAt ?? new Date().toISOString();
            else delete next.mutedAt;
            return next;
          });
          tx.set(ref, { links }, { merge: true });
        });
        logger.info(`journalGuest: ${req.action} in ${req.journalKey}`);
        return { ok: true };
      }
      case 'leave': {
        const ref = privateDoc(db, req.journalKey, JournalGuestLinksDoc);
        await db.runTransaction(async (tx) => {
          tx.set(ref, { links: applyLeave(linksOf((await tx.get(ref)).data()), req.code, new Date().toISOString()) }, { merge: true });
        });
        logger.info(`journalGuest: a guest left ${req.journalKey}`);
        return { ok: true };
      }
      case 'invite':
        await inviteByGuest(db, req.journalKey, ctx, request.data);
        return { ok: true };
      case 'visit':
      case 'open': {
        if (req.action === 'open') await requirePublished(db, req.journalKey, req.footprintKey as string);
        const ip = clientIpOf(request.rawRequest);
        const changes = await reportVisit(db, req.journalKey, req.code, ctx.journal['authorKeys'], {
          now: new Date().toISOString(), personKey: pk, ip: ip === 'unknown' ? '' : ip, ...(req.device as NonNullable<GuestRequest['device']>),
          ...(req.footprintKey ? { footprintKey: req.footprintKey } : {}), ...(req.marks ? { marks: req.marks } : {}),
        });
        return req.action === 'visit' ? { ok: true, changes } : { ok: true };
      }
    }
  },
);

/**
 * The email of each author and guest for the journal's authors (spec 1.154 §9, journal-author tier): the
 * tenant's favorite email (`emailFor`), '' when there is none. Membership comes from server-written data only
 * (`authorKeys`, the guest links) — never from the `authors`/`guests` arrays that change records materialise. Authors only — `manageJournalGuest` is
 * behind `requireJournalAuthor`, and nothing here ever reaches a guest.
 */
async function journalPeople(db: Firestore, journalKey: string, tenantId: string): Promise<{ personKey: string; email: string }[]> {
  const [journal, links] = await Promise.all([
    db.collection(JournalCollection).doc(journalKey).get(), privateDoc(db, journalKey, JournalGuestLinksDoc).get(),
  ]);
  const deps = createFirestoreDeps();
  return Promise.all(peopleKeys(journal.data()?.['authorKeys'], linksOf(links.data()))
    .map(async (personKey) => ({ personKey, email: await deps.emailFor(personKey, tenantId) })));
}

/**
 * Stores an author-entered email for a person of the tenant (spec 1.154 §9) — only when the person has no
 * email in this tenant yet; an existing address is never changed. One transaction, so a double tap cannot
 * add two favorites. Shape per the address model: flat `addresses`, `parentKey` `person.<okey>`, channel
 * email, favorite unless a live favorite email already exists, `tenants: [tenantId]` (provenance).
 * The answer is the same whether something was stored or not: it never tells whether an address exists.
 */
async function storeEmailIfMissing(db: Firestore, tenantId: string, personKey: string, email: string): Promise<void> {
  const parentKey = `person.${personKey}`;
  const stored = await db.runTransaction(async (tx) => {
    const snap = await tx.get(db.collection(AddressCollection).where('parentKey', '==', parentKey));
    const emails = snap.docs.map((d) => d.data())
      .filter((a) => a['isArchived'] !== true && a['addressChannel'] === 'email' && Array.isArray(a['tenants']) && (a['tenants'] as string[]).includes(tenantId));
    if (emails.some((a) => typeof a['email'] === 'string' && a['email'] !== '')) return false;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { okey, ...address } = { ...new AddressModel(tenantId) };
    tx.create(db.collection(AddressCollection).doc(), {
      ...address, addressChannel: 'email', email, parentKey, tenants: [tenantId],
      isFavorite: !emails.some((a) => a['isFavorite'] === true), isArchived: false,
      index: `n:${email} p:${parentKey} o:`,
    });
    return true;
  });
  // no address in the log (PII)
  logger.info(`manageJournalGuest: email for ${personKey}: ${stored ? 'stored' : 'kept existing'}`);
}

/**
 * The banner a notice shows instead of the layout's (1.234): a live photo of this journal, cropped from its middle and
 * signed without expiry — a mail is read days later. Undefined (the layout's banner) for no, a malformed or an unknown key.
 */
async function noticeBannerUrl(db: Firestore, journalKey: string, key: unknown): Promise<string | undefined> {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(key)) return undefined;
  const image = (await sub(db, journalKey, JournalImageCollection).doc(key).get()).data();
  const path = image?.['path2048'];
  if (!image || image['isArchived'] === true || typeof path !== 'string' || path === '') return undefined;
  return signImgixUrl(IMGIX_PRIVATE_HOST, imgixPrivateToken.value(), path, { ...NOTICE_BANNER_PARAMS });
}

/**
 * The frame of a notice (1.234): the banner and the email template the author chose. A malformed template key counts as
 * none; one the tenant may not use is refused by the renderer, and the journal's layout frames the mail instead.
 */
async function noticeFrame(db: Firestore, journalKey: string, d: Data): Promise<NoticeFrame> {
  const layout = typeof d['layout'] === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(d['layout']) ? d['layout'] : undefined;
  return { bannerUrl: await noticeBannerUrl(db, journalKey, d['bannerImageKey']), layout };
}

/**
 * Guests of a journal for its authors (plans 7, 8): links — list, create (or reuse a live one), expiry, revoke, restore
 * (the latest blocked link works again), renew (the old link is blocked for good, a new one made);
 * notices — `previewNotice` (what changed since the last notice, the proposed text, who would receive it), `renderNotice`
 * (the mail as a guest sees it, with an optional `bannerImageKey` and email template `layout`, placeholders filled, 1.234) and
 * `sendNotice` (the author's possibly changed text to every live, unmuted guest, or to those of the optional `personKeys`); people (spec 1.154 §9) —
 * `people` (the email of every author and guest) and `hasEmail` (only whether a tenant person has one); `checkPages` (spec 1.243) — the
 * title of each given internal page as guests see it, '' when they cannot;
 * `create` takes an optional `email`, stored for a person who has none; `addGroup` makes the links for the members of a group (`groupKey`)
 * who are no guests yet, without any mail (`addGroupGuests`); `invite` (spec 1.232 §5.7) makes a guest from an email and
 * names alone — creates a tagged person (a guest of this journal with that email, or for a vault reader a known person, is reused), links it, mails the link, answers `{ link }` — and `release` deletes a removed guest's visit history (spec 1.242) and archives such a person when nothing uses it. The link
 * codes live in `journals/{jk}/private/guestLinks`, which no client can read.
 */
export const manageJournalGuest = onSecureCall('manageJournalGuest',
  { ...SMALL, timeoutSeconds: 300, enforceAppCheck: true, cors: true, secrets: [imgixPrivateToken, 'SENTRY_FUNCTIONS_DSN'] },
  async (request: CallableRequest<unknown>): Promise<Data> => {
    checkAppCheckToken(request as never, 'manageJournalGuest');
    checkAuthentication(request as never, 'manageJournalGuest');
    const d = (typeof request.data === 'object' && request.data !== null ? request.data : {}) as Data;
    const db = getFirestore();
    const caller = await requireJournalAuthor(db, request.auth?.uid ?? '', d['journalKey']);
    const action = d['action'];
    const appUrl = (await tenantLinks(caller.tenantId)).appUrl;
    const url = (code: string) => `${appUrl}/g/${caller.journalKey}/${code}`;
    const view = (l: JournalGuestLink) => ({ personKey: l.personKey, url: url(l.linkCode), expiresAt: l.expiresAt ?? '', revokedAt: l.revokedAt ?? '', mutedAt: l.mutedAt ?? '' });
    const ref = privateDoc(db, caller.journalKey, JournalGuestLinksDoc);
    if (action === 'list') return { links: linksOf((await ref.get()).data()).map(view) };
    if (action === 'renderNotice') {
      const notice = checkNotice(d['subject'], d['text']);
      if (!notice) throw new HttpsError('invalid-argument', 'notice');
      const guests = checkNoticeGuests(d['personKeys']);
      if (guests === null) throw new HttpsError('invalid-argument', 'personKeys');
      return { html: await renderNotice(db, caller.tenantId, caller.journalKey, appUrl, notice, await noticeFrame(db, caller.journalKey, d), guests) };
    }
    if (action === 'previewNotice' || action === 'sendNotice') {
      const journal = (await db.collection(JournalCollection).doc(caller.journalKey).get()).data() ?? {};
      if (action === 'previewNotice') return { ...(await previewNotice(db, caller.journalKey, journal, caller.tenantId)) };
      const notice = checkNotice(d['subject'], d['text']);
      if (!notice) throw new HttpsError('invalid-argument', 'notice');
      const guests = checkNoticeGuests(d['personKeys']);
      if (guests === null) throw new HttpsError('invalid-argument', 'personKeys');
      try {
        return { sent: await sendNotice(db, caller.journalKey, caller.tenantId, notice, await noticeFrame(db, caller.journalKey, d), guests) };
      } catch (error) {
        if (error instanceof NoticeTooSoon) throw new HttpsError('resource-exhausted', 'notice-too-soon');
        throw error;
      }
    }
    if (action === 'checkPages') return { pages: await checkGuestPages(db, caller.journalKey, caller.tenantId, d['urls']) };
    if (action === 'people') return { people: await journalPeople(db, caller.journalKey, caller.tenantId) };
    if (action === 'hasEmail') {
      // only whether one exists — the address itself never leaves (R6): for a person about to become a guest
      const personKey = d['personKey'];
      if (!isJournalKey(personKey)) throw new HttpsError('invalid-argument', 'personKey');
      if (!(await personInTenant(db, personKey, [caller.tenantId]))) throw new HttpsError('failed-precondition', 'person not in tenant');
      return { hasEmail: (await createFirestoreDeps().emailFor(personKey, caller.tenantId)) !== '' };
    }
    if (action === 'invite') {
      // a guest named by email alone (spec 1.232 §5.7): checked and counted before anything is read or written
      const invite = parseInvite(d);
      if (!invite) throw new HttpsError('invalid-argument', 'invite');
      const { typed, email } = invite;
      // per author (uid) across all journals; Firestore-backed fixed 24 h window, so a cold start cannot reset it.
      // Fails closed: this sends mail, so an unreachable datastore must not lift the limit.
      const limit = await checkRateLimit('journalInvite', caller.uid, { limit: INVITES_PER_AUTHOR_PER_DAY, windowMs: 86_400_000, failClosed: true });
      if (!limit.allowed) throw new HttpsError('resource-exhausted', limit.unavailable ? 'invite-unavailable' : 'invite-limit');
      // Only a vault reader may have a known person reused (R12); everybody else always gets a new guest person, so the
      // answer ({ link } only) reveals nothing about whether the address was known.
      // A re-invite of an email a guest of THIS journal already has reuses that guest (any author: they see these
      // guests already); its live link is kept (an expired one is reopened), and the mail goes out again — the author asked again.
      const linked = await findLinkedGuest(db, caller.journalKey, typed, caller.tenantId);
      const roles = linked ? undefined : ((await db.collection(UserCollection).doc(caller.uid).get()).data() ?? {})['roles'];
      // the lookup gets the typed spelling too: a stored address may be mixed-case
      const known = linked ?? (mayReuseByEmail(roles) ? await findGuestPerson(db, typed, caller.tenantId) : undefined);
      if (known && !linked) await storeEmailIfMissing(db, caller.tenantId, known, email);
      const link = (known ? await linkGuest(db, caller.journalKey, caller.tenantId, known) : undefined)
        ?? await linkNewGuest(db, caller.journalKey, caller.tenantId, invite);
      const journal = (await db.collection(JournalCollection).doc(caller.journalKey).get()).data() ?? {};
      const author = (await db.collection(PersonCollection).doc(caller.personKey).get()).data();
      await queueInviteMail(db, {
        journalKey: caller.journalKey, tenantId: caller.tenantId, to: email, link: url(link.linkCode), journalTitle: String(journal['title'] ?? ''),
        authorName: `${author?.['firstName'] ?? ''} ${author?.['lastName'] ?? ''}`.trim(),
      });
      logger.info(`manageJournalGuest: invited a guest to ${caller.journalKey}`);
      return { link: url(link.linkCode) };
    }
    if (action === 'addGroup') {
      const result = await addGroupGuests(db, caller, d['groupKey']);
      logger.info(`manageJournalGuest: added a group to ${caller.journalKey}: ${result.guests.length} new, ${result.already} listed, ${result.noEmail} without email, ${result.blocked} blocked`);
      return { ...result };
    }
    if (action === 'release') {
      const personKey = d['personKey'];
      if (!isJournalKey(personKey)) throw new HttpsError('invalid-argument', 'personKey');
      // every removed guest, whether the person is archived or not; a failure fails the call, so it can be repeated
      await deleteGuestHistory(db, caller.journalKey, personKey);
      const released = await releaseGuestPerson(db, caller.journalKey, personKey, caller.tenantId);
      logger.info(`manageJournalGuest: release in ${caller.journalKey}: ${released ? 'archived' : 'kept'}`);
      return {};
    }
    if (action !== 'create' && action !== 'expiry' && action !== 'revoke' && action !== 'restore' && action !== 'renew') {
      throw new HttpsError('invalid-argument', 'action');
    }
    const personKey = d['personKey'];
    if (!isJournalKey(personKey)) throw new HttpsError('invalid-argument', 'personKey');
    // a guest is a person of the journal's tenant — never a link to another tenant's person
    // an optional email for a guest who has none yet (spec 1.154 §9): checked before anything is read or written
    const email = action === 'create' && d['email'] !== undefined ? parseGuestEmail({ personKey, email: d['email'] }).email : undefined;
    // these three hand out a link that works
    const opens = action === 'create' || action === 'restore' || action === 'renew';
    if (opens && !(await personInTenant(db, personKey, [caller.tenantId]))) throw new HttpsError('failed-precondition', 'person not in tenant');
    if (email) await storeEmailIfMissing(db, caller.tenantId, personKey, email);
    const expiresAt = typeof d['expiresAt'] === 'string' && !Number.isNaN(Date.parse(d['expiresAt'])) ? new Date(d['expiresAt']).toISOString() : null;
    const link = await db.runTransaction(async (tx) => {
      const [linksSnap, personSnap] = await tx.getAll(ref, db.collection(PersonCollection).doc(personKey));
      // picked again while a `release` archived this guest person: no link to a person that is gone
      if (opens && isReleasedGuest(personSnap.data(), caller.tenantId)) throw new HttpsError('failed-precondition', 'person archived');
      const links = linksOf(linksSnap.data());
      const now = new Date().toISOString();
      const newCode = () => newLinkCode(() => randomBytes(16).toString('hex'));
      // handing out the link means the guest should get in: an expired one is reopened, as for an invite
      const result = action === 'create' ? applyInvite(links, personKey, now, newCode) : applyManage(links, action, personKey, now, newCode, expiresAt);
      tx.set(ref, { links: result.links, tenants: [caller.tenantId] }, { merge: true });
      return result.link;
    });
    if (!link) throw new HttpsError('not-found', 'no live link');
    return { link: view(link) };
  },
);
