import type { Timestamp } from 'firebase/firestore';
import { DEFAULT_DATE, DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS, DEFAULT_TITLE } from '@okr/shared-constants';
import { OkrModel, SearchableModel, TaggedModel } from './base.model';
import { AvatarInfo } from './avatar-info';
import { ImageConfig } from './image.model';
import { TransportMode } from './page.model';

/**
 * A travel journal (spec 1.113): co-edited by its authors on their iPads, offline-first, read and
 * commented by invited guests. Its footprints are CMS pages of type 'footprint' (see FOOTPRINT_PAGE_TYPE).
 */
export type JournalState = 'draft' | 'active' | 'closed';

/**
 * A stop of the trip plan (1.234), entered before the trip: guests can fly over the route before any footprint exists,
 * and a footprint names the stop it belongs to (`PageModel.plannedStopKey`). Stored as `JournalModel.plan`, in order.
 */
export interface PlannedStop {
  key: string; // random, unique within the plan
  placeName: string; // e.g. «Neko Harbour»
  latitude: number;
  longitude: number;
  startDate: string; // StoreDate, planned arrival
  endDate?: string; // StoreDate, planned departure
  transport?: TransportMode; // how the travellers plan to get TO this stop
  note?: string; // shown to guests
}

/** A guest is a person. Their personal link lives in JournalGuestLinks, never on the journal document. */
export interface JournalGuest {
  person: AvatarInfo;
}

/**
 * The personal links of a journal's guests, at `journals/{okey}/private/guestLinks` — readable by the
 * journal's authors only. Guests can read the journal document, and Firestore rules cannot hide a
 * single field, so a link code on the journal would let every guest sign in as every other guest.
 * `linkCode` is a random 128-bit code; setting `revokedAt` ends that guest's access, and so does passing
 * `expiresAt`. `mutedAt` is set when the guest mutes the journal: no notifications while it is set (plan 7,
 * approved 2026-10-24).
 */
export interface JournalGuestLink {
  personKey: string;
  linkCode: string;
  revokedAt?: string; // ISO timestamp
  expiresAt?: string; // ISO timestamp; the link stops working after it
  mutedAt?: string; // ISO timestamp; no notifications while set
}

export interface JournalGuestLinks {
  links: JournalGuestLink[];
}

export class JournalModel implements OkrModel, SearchableModel, TaggedModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;
  public index = DEFAULT_INDEX;
  public tags = DEFAULT_TAGS;
  public notes = DEFAULT_NOTES;
  public title = DEFAULT_TITLE; // e.g. «Antarktis 2027»
  public subTitle = DEFAULT_TITLE;
  public cover?: ImageConfig;
  public coverImageKey?: string; // FK -> journals/{okey}/images: the photo on the book cover and the web hero
  public coverLabel?: string; // text on the cover, e.g. «Antarktis»
  public lastPageLabel?: string; // text on the last page of the book, e.g. «© 2027 B. Kaiser»
  public startDate = DEFAULT_DATE; // StoreDate
  public endDate = DEFAULT_DATE; // StoreDate
  public tripKey?: string; // FK -> trips, optional
  public authors: AvatarInfo[] = []; // persons who may write
  public authorKeys: string[] = []; // person.okey of every author — for rules and array-contains queries
  public guests: JournalGuest[] = []; // persons who may read, comment and like
  public state: JournalState = 'draft';
  public plan: PlannedStop[] = []; // the trip plan in travel order (1.234); absent on legacy journals: read as []
  public footerKey?: string; // FK -> templates (kind 'footer'); absent or '' = none
  public guestPageUrls?: string[]; // paths of internal pages for guests, in display order
  public showAlbum?: boolean; // album of all photos in the guest view; absent = off

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

/**
 * An image of a journal as the web story and guests read it (spec 1.113 §3), at
 * `journals/{journalKey}/images/{okey}`, written by the applyJournalChange function only.
 * `path2048`/`path400` are Storage paths in the private bucket, read through signed URLs.
 */
export interface JournalImageModel {
  okey: string;
  tenants: string[];
  isArchived: boolean;
  journalKey: string;
  authorKey: string;
  takenAt?: string; // ISO local time from EXIF
  latitude?: number;
  longitude?: number;
  width: number;
  height: number;
  path2048: string;
  path400: string;
  videoPath?: string; // a video clip: the mp4 in the private bucket (path2048/path400 are its poster frame)
  durationSec?: number; // a video clip: length in seconds
  animPath?: string; // a GIF added in the browser: the original (animated) GIF; path2048/path400 are its first frame
}

export const JournalCollection = 'journals';
// Subcollections of journals/{okey}, written by the applyJournalChange function only (plan 4): the journal's
// footprints (PageModel, type 'footprint'), blocks (sections) and images. Kept under the journal so read rules
// can be scoped to its authors and guests without touching the CMS 'pages'/'sections' queries.
export const JournalFootprintCollection = 'footprints';
export const JournalSectionCollection = 'sections';
export const JournalImageCollection = 'images';
export const JournalCommentCollection = 'comments'; // CommentModel shape, parentKey 'page.<footprintKey>'
export const JournalReactionCollection = 'reactions'; // ReactionModel shape, id reactionKey(parentKey, personKey)
export const JournalTrackCollection = 'tracks'; // the derived tracker copies, doc id trackKeyOf(journalKey, tripKey) = 'trk__<journalKey>__<tripKey>' (1.154 phase 5)
export const JournalLockCollection = 'journal-locks'; // ephemeral edit locks, doc id `${journalKey}_${entityKey}` (1.126 §6.2)
export const JournalPrivateCollection = 'private'; // subcollection, authors only: docs 'peer' and 'guestLinks'
export const JournalGuestLinksDoc = 'guestLinks';
export const JournalPeerDoc = 'peer';
export const JournalNotifyDoc = 'notify'; // private: { lastNotifiedAt } — the digest cursor (plan 7)
export const JournalGuestSeqDoc = 'guestSeq'; // private: per guest the last seq of their change records
export const JournalModelName = 'journal';

// Who opened the journal with a guest link: subcollections of journals/{okey}, no client access.
export const JournalGuestVisitCollection = 'guest-visits';
export const JournalGuestStatsCollection = 'guest-stats';

export interface JournalVisitPlace {
  city: string;
  country: string;
  latitude?: number;
  longitude?: number;
}

/** One visit of a guest from one IP address, at `journals/{jk}/guest-visits/{visitKey}`. */
export interface JournalGuestVisit {
  personKey: string;
  startedAt: string; // ISO timestamp
  lastAt: string; // ISO timestamp
  ip: string; // '' when unknown
  deviceId: string; // random, kept by the guest's browser
  os: string;
  browser: string;
  footprintKeys: string[]; // footprints opened in this visit
  place?: JournalVisitPlace; // absent = not looked up yet; empty strings = unknown
  expireAt?: Timestamp; // Firestore TTL: startedAt + 90 days
}

/**
 * A guest's totals, at `journals/{jk}/guest-stats/{personKey}`; they outlive the visit records. A document first written
 * at the hourly visit limit holds only `personKey`, `seen` and `seenAt`: a reader must not count on the totals.
 */
export interface JournalGuestStats {
  personKey: string;
  firstAt: string; // ISO timestamp
  lastAt: string; // ISO timestamp
  visits: number;
  footprints: Record<string, number>; // per footprint key, the number of visits that opened it
  // for the guest's «new» and «changed» badges (1.243), per guest over all devices
  seen?: Record<string, string>; // footprint key → content mark, as last sent by the guest page
  baseline?: Record<string, string>; // `seen` of the previous visit; absent during the first one
  seenAt?: string; // ISO timestamp of the last activity, decides when a new visit starts
}

/**
 * The travel book of a journal (spec 1.113 phase 2 §6): one document per journal at `journal-books/{journalKey}`,
 * read and written by the journal's authors only. `export` and `prints` are also written by the exportJournalBook
 * function (Admin SDK). Image ids are the journal image entity keys (`ImageView.key`, `journals/{jk}/images`).
 */
export type BookTemplate = 'full' | 'two-portrait' | 'two-landscape' | 'hero-2' | 'hero-3';

/** A hand-set page of an album block: which template, which photos. */
export interface BookPageOverride {
  template: BookTemplate;
  imageKeys: string[];
}

export interface JournalBookPrint {
  bleedMm: number;
  pageMultiple: number;
  iccProfile: 'fogra39';
  cover: 'none' | 'softcover' | 'hardcover';
  spineMm?: number;
  wrapMm?: number;
}

/** The last export, written by the function only (rules forbid the client to touch it). */
export interface JournalBookExport {
  kind: 'print' | 'screen';
  state: 'running' | 'done' | 'failed';
  progress?: number;
  startedAt: string; // ISO timestamp
  finishedAt?: string; // ISO timestamp
  bookPath?: string; // Storage path in the private bucket
  coverPath?: string;
  pageCount?: number;
  warnings?: number;
  error?: string;
}

export class JournalBookModel {
  public okey = DEFAULT_KEY; // = journalKey
  public tenants = DEFAULT_TENANTS;
  public title?: string; // overrides the journal's title
  public subTitle?: string;
  public coverImageKey?: string; // always one of the journal's images
  public hiddenImageKeys: string[] = []; // photos left out of the book
  public fitWhole: string[] = []; // imageKeys shown «ganz zeigen»
  public footprints: Record<string, { showComments: boolean; commentKeys: string[] }> = {}; // by footprint (page) key
  public albums: Record<string, { pages: BookPageOverride[] }> = {}; // by album section key
  public prints: Record<string, { width: number; height: number }> = {}; // uploaded print photos by imageKey
  public print: JournalBookPrint = { bleedMm: 3, pageMultiple: 4, iccProfile: 'fogra39', cover: 'none' };
  public export?: JournalBookExport;
  public updatedAt = ''; // ISO timestamp
  public updatedBy = ''; // person key
}

export const JournalBookCollection = 'journal-books';
