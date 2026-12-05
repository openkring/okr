import { DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel, SearchableModel, TaggedModel } from './base.model';

/**
 * «Users help users» (UHU, spec 1.188 §6). Members of different clubs help each other with the app.
 * The shared first-level scope (1LS) lives in the marker tenant `'uhu'`; a second-level helper (2LS)
 * is a plain tenant document.
 */
export type UhuLevel = '1ls' | '2ls';
export type UhuChannel = 'chat' | 'call' | 'email' | 'external';

export interface UhuCompensation {
  kind: 'hour' | 'flat';
  amount: number; // minor units, CHF
  currency: 'CHF';
}

/**
 * One document per person and level scope. Document id = `<personKey>` for 1LS, `<tenantId>.<personKey>` for 2LS.
 * The helper's Stripe Connect account id is NOT stored here (functions-only `uhu-payouts`).
 */
export class UhuHelperModel implements OkrModel, SearchableModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS; // ['uhu'] for 1LS, [clubTenant] for 2LS
  public isArchived = false;
  public index = DEFAULT_INDEX; // for search
  public level: UhuLevel = '1ls';
  public personKey = '';
  public displayName = ''; // chosen by the helper, default «Vorname N.»
  public homeTenant = ''; // the helper's own club tenant id
  public homeTenantName = ''; // shown only if showClub is true
  public showClub = false; // opt-in: show the club name on the profile
  public avatarKey = ''; // optional, '' = initials
  public intro = ''; // up to 500 characters
  public topicKeys: string[] = []; // from the UHU topic list
  public languages: string[] = ['de']; // de, fr, it, en, es
  public channels: UhuChannel[] = ['chat']; // what the helper offers
  public externalChannelLabel = ''; // e.g. «Signal» — the number is NOT stored here
  public availability = ''; // free text: «abends», «am Wochenende»
  public isPaused = false; // holiday: hidden from search, open requests stay
  public isDefault2ls = false; // created automatically for a tenant admin
  public compensation?: UhuCompensation; // absent = free
  public thanksCount = 0; // trigger-maintained
  public ratingCount = 0; // trigger-maintained
  public ratingSum = 0; // trigger-maintained; average shown from 3 ratings on
  public conductAcceptedAt = ''; // StoreDateTime of accepting the UHU rules
  public partnerKey = ''; // FK -> partners doc; set only by the operator (setUhuHelperPartner), '' = no partner
  public partnerName = ''; // display copy of the partner's name, set together with partnerKey
  public createdAt = '';
}

export const UhuHelperCollection = 'uhu-helpers';
export const UhuHelperModelName = 'uhuHelper';

export type UhuRequestState = 'requested' | 'accepted' | 'declined' | 'cancelled' | 'done' | 'awaitingPayment' | 'paid' | 'closed' | 'expired';

export class UhuRequestModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS; // 1LS: ['uhu']; 2LS: [clubTenant]
  public isArchived = false;
  public level: UhuLevel = '1ls';
  public helperKey = ''; // okey of the UhuHelperModel
  public helperPersonKey = '';
  public helperName = '';
  public requesterPersonKey = '';
  public requesterName = ''; // display name at the time of writing
  public requesterTenant = ''; // shown to the helper only if the requester allows
  public topicKey = '';
  public title = ''; // 3–80 characters
  public description = ''; // up to 2000 characters
  public preferredChannels: UhuChannel[] = ['chat'];
  public allowsScreenSharing = false; // the requester's consent; can be given later
  public state: UhuRequestState = 'requested';
  public matrixRoomId = ''; // the DM created on accept
  public compensation?: UhuCompensation; // copied from the helper at request time, frozen
  public hours = 0; // set by the helper on «Erledigt» when kind = 'hour'
  public amountDue = 0; // minor units, computed on «Erledigt»
  public paymentKey = ''; // FK -> uhu-payments (functions only)
  public thankedAt = '';
  // No ratedAt here: the helper can read the request, and a timestamp would link it to the rating.
  public createdAt = '';
  public answeredAt = '';
  public doneAt = '';
}

export const UhuRequestCollection = 'uhu-requests';
export const UhuRequestModelName = 'uhuRequest';

/** Sub-document `uhu-requests/{okey}/private/contact`: how the requester reaches the helper off-platform. */
export interface UhuRequestContact {
  helperContact: string;
  channel: 'email' | 'external';
  label: string;
}
export const UhuRequestContactPath = 'private/contact';

/**
 * Written only by the nightly job from the pending queue. Names the helper and the request's month,
 * never the requester or the request key.
 */
export class UhuRatingModel implements OkrModel {
  public okey = DEFAULT_KEY; // random id, not derived from the request
  public tenants: string[] = ['uhu'];
  public isArchived = false; // a moderator hides a rating by archiving it
  public helperKey = '';
  public entryKey = ''; // '' = rates a helper; set = rates a library entry
  public stars = 5; // 1..5
  public text = ''; // up to 500 characters
  public month = ''; // 'yyyy-mm' — no day, no time
  public topicKey = '';
}

export const UhuRatingCollection = 'uhu-ratings';
export const UhuRatingQueueCollection = 'uhu-rating-queue'; // functions only: pending ratings
export const UhuRatedCollection = 'uhu-rated'; // functions only: marks requests already rated

export type UhuEntryKind = 'video' | 'guide';
export type UhuEntryState = 'draft' | 'review' | 'published' | 'hidden';

export class UhuLibraryEntryModel implements OkrModel, SearchableModel, TaggedModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = ['uhu'];
  public isArchived = false;
  public index = DEFAULT_INDEX; // for search
  public tags = DEFAULT_TAGS;
  public kind: UhuEntryKind = 'guide';
  public title = '';
  public summary = ''; // up to 300 characters, shown on the card and to non-buyers
  public body = ''; // guide: rich text (the article block editor's HTML)
  public videoUrl = ''; // video: YouTube/Vimeo link, or ''
  public videoDocumentKey = ''; // video: path of the uploaded file in the private bucket (uhu/library/<okey>/<uuid>.<ext>), or ''
  public topicKeys: string[] = [];
  public language = 'de';
  public kringVersion = ''; // app version the entry was written against, e.g. '7.65'
  public authorPersonKey = '';
  public authorName = '';
  public state: UhuEntryState = 'draft';
  public price = 0; // minor units, 0 = free
  public allowKringReuse = false; // author opt-in: Kring may reuse the entry as app help
  public thanksCount = 0;
  public ratingCount = 0;
  public ratingSum = 0;
  public createdAt = '';
  public publishedAt = '';
  public updatedAt = '';
  public reviewNote = ''; // moderator's reason when a submitted entry is returned to draft; up to 500 characters
}

export const UhuLibraryCollection = 'uhu-library';

export type UhuReportTarget = 'helper' | 'request' | 'rating' | 'entry';

/** A user's report of a profile, request or rating (spec §16). Written via function; read by moderators. */
export class UhuReportModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = ['uhu'];
  public isArchived = false;
  public target: UhuReportTarget = 'helper';
  public targetKey = '';
  public reason: 'spam' | 'rude' | 'wrong' | 'other' = 'other';
  public text = ''; // up to 500 characters
  public reporterPersonKey = '';
  public state: 'open' | 'resolved' = 'open';
  public createdAt = '';
}

export const UhuReportCollection = 'uhu-reports';

/**
 * A reader's follow list for the Monday digest (spec 1.188 §14, B5). Doc id = personKey.
 * Holds topic keys only; the digest reads it, nothing else does.
 */
export class UhuFollowModel {
  public okey = DEFAULT_KEY; // = personKey
  public tenants: string[] = ['uhu'];
  public topicKeys: string[] = []; // up to 20, from the UHU topic list
  public updatedAt = ''; // StoreDateTime
}

export const UhuFollowCollection = 'uhu-follows';
