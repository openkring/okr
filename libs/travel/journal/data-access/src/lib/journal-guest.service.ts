import { Injectable } from '@angular/core';
import { PlannedStop, SectionFeedback, TransportMode } from '@okr/shared-models';
import { GuestAccessView, IcebergsRes, JournalSectionType, NoticeGuest, NoticeToSend, PlannedStopState, ReactionSummary, TrackCopy, TrackCopyPhoto } from '@okr/travel-journal-util';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { activeFirebaseApp } from '@okr/shared-config';

/**
 * The guest callables of the travel journal (spec 1.113 §7, plan 7): `manageJournalGuest` for the authors
 * (links: list, create, addGroup, expiry, revoke, restore, renew; notices; people, hasEmail; checkPages; invite, release), `journalGuestAccess` (their visits) and `journalGuest` for the guest page, where the link code is the
 * only credential (view, page, comment, deleteComment, react, unreact, settings, mute, unmute, leave, invite, visit, open; like/unlike for old pages only).
 */
export interface GuestLinkView { personKey: string; url: string; expiresAt: string; revokedAt: string; mutedAt: string }

export type GuestChannel = 'email' | 'none';

/** What «Gruppe hinzufügen» did: `guests` have a link now and need their guest record; the others were left out. */
export interface GroupGuestsView {
  guests: { personKey: string; firstName: string; lastName: string; gender: string }[];
  already: number;
  noEmail: number;
  /** blocked or removed before: only added again one by one */
  blocked: number;
}

/** An author's or guest's email as the journal's authors see it (spec 1.154 §9); '' when the person has none. */
export interface JournalPersonEmail { personKey: string; email: string }

export interface NoticePreview {
  subject: string;
  text: string;
  recipients: { email: number; none: number; muted: number };
  /** the guests counted under `email`; absent from an older server, which cannot send to a choice of them either */
  guests?: NoticeGuest[];
}

export interface GuestPhotoView { key: string; width: number; height: number; latitude?: number; longitude?: number; takenAt?: string; url: string; thumb: string }
export interface GuestVideoView { key: string; width: number; height: number; durationSec: number; poster: string; url: string }
export interface GuestCommentView {
  key: string; authorName: string; text: string; createdAt: string; mine: boolean;
  /** the commenter's avatar storage path, '' without one (1.234); absent from an older server */
  authorAvatar?: string;
}
/** The comments and reaction chips of one section or image; empty while its switch is off. */
export interface GuestFeedbackView { reactions: ReactionSummary[]; comments: GuestCommentView[] }
/** A track photo as a guest receives it: its position and time from the track copy, signed URLs of the journal image. */
export interface GuestTrackPhotoView extends TrackCopyPhoto { url: string; thumb: string }
/**
 * The track of a track section (spec 1.154 phase 5): the allow-listed copy without the trip key — sections with the
 * encoded points (`trackPointsOf` decodes them) — and only photos of live journal images, signed. No activity metrics.
 */
export type GuestTrackView = Omit<TrackCopy, 'tripKey' | 'photos'> & { photos: GuestTrackPhotoView[] };
/**
 * A section of a published footprint as a guest receives it (spec 1.154 phase 2): the CMS type, title, html and
 * properties (image references name journal images in `ImageConfig.label`, their `url` is empty) plus the signed
 * photos (`sectionImageKeys` order) and clips (`sectionClipKeys` order). No person data beyond the author's name
 * and avatar storage path (`authorAvatar`, 1.234: '' without one, absent from an older server).
 * Phase 4: the switches in effect (`feedback`), the section's own reactions and comments, and per journal image key
 * (`images`, only while an image switch is on) the image's. Absent from a server older than phase 4.
 */
export interface GuestSectionView extends Partial<GuestFeedbackView> {
  key: string; type: JournalSectionType; title: string; html: string; properties: Record<string, unknown>;
  authorName: string; authorAvatar?: string; photos: GuestPhotoView[]; videos: GuestVideoView[];
  feedback?: SectionFeedback; images?: Record<string, GuestFeedbackView>;
  /** a track section whose track is there and live (phase 5); absent otherwise and from an older server */
  track?: GuestTrackView;
}
/** The footprints that are new or changed since the guest's previous visit (spec 1.243), by key. */
export interface GuestChangesView { new: string[]; changed: string[] }

export interface GuestFootprintView {
  /** content mark, sent back with `report('visit')`; absent from an older server */
  mark?: string;
  key: string; title: string; placeName: string; date: string; time: string; latitude?: number; longitude?: number;
  weather?: { code: number; min: number; max: number; precip: number; sunrise?: string; sunset?: string };
  transport?: TransportMode;
  /** the writer's avatar storage path (first section's author, else the first journal author), '' without one (1.234) */
  authorAvatar?: string;
  /** the planned stop this footprint reached (1.234); absent when none, or from an older server */
  plannedStopKey?: string;
  /** absent from a server older than 1.154 (it sent `blocks`): read as `[]` */
  sections?: GuestSectionView[]; likes: number; liked: boolean; comments: GuestCommentView[];
}
/** A planned stop as a guest sees it (1.234): visited / skipped / ahead count published footprints only. */
export type GuestPlannedStopView = PlannedStop & { state: PlannedStopState };

/**
 * A section of an internal page as a guest receives it (spec 1.243): only fields that the server lists per type. Html is
 * cleaned, stored images are full public addresses, buttons without an allowed target are gone. Links to internal
 * pages come as paths, also when a full address into the app is stored: the guest page turns them into guest links or
 * plain text.
 */
export interface GuestPageSection {
  key: string; type: 'article' | 'hero' | 'album' | 'map' | 'iframe'; title: string; subTitle: string; intro: string; introPosition: string;
  /** a ColorIonic index, '' = none stored */
  color: string | number;
  colSize: string;
  /** colSize and position place the image of an article without blocks; `htmlContent` is '' for one with blocks */
  content: { htmlContent: string; colSize?: number; position?: number };
  properties: Record<string, unknown>;
}
/**
 * An internal page that a guest may open: listed by the journal, or behind a picture of an album on a listed page. It has at least
 * one section. `pageKeys` = the pages of the second kind; absent from an older server.
 */
export interface GuestPageView { key: string; title: string; subTitle: string; sections: GuestPageSection[]; pageKeys?: string[] }
/** A page in the overview; `image` is a full public address, absent without a picture or from an older server. */
export interface GuestPageCard { key: string; title: string; image?: string }

export interface GuestJournalView {
  /** startDate: StoreDate or '' (absent from an older server) — the first day of the trip for «Tag N» */
  journal: { key: string; title: string; subTitle: string; startDate?: string };
  me: { personKey: string; name: string; channel: GuestChannel; muted: boolean; expiresAt: string };
  footprints: GuestFootprintView[];
  /**
   * The journal route as [lat, lng] in time order (phase 5, decision 5): photo positions of published footprints only,
   * at most 2,000 points. Sent once, only when a map section has `properties.showRoute`; absent from an older server.
   */
  route?: [number, number][];
  /** The trip plan (1.234), sent whenever the journal has stops; absent without a plan or from an older server. */
  plan?: GuestPlannedStopView[];
  /** The footer under each footprint page (1.243): html cleaned by the server, with inline styles. Absent without a usable one. */
  footer?: string;
  /** The listed pages that can be shown, in the authors' order (1.243); absent when there is none. */
  pages?: GuestPageCard[];
  /** Whether there is an album of all photos (1.243). */
  album?: true;
}

@Injectable({ providedIn: 'root' })
export class JournalGuestService {
  private call<T>(name: string, payload: unknown): Promise<T> {
    return httpsCallable<unknown, T>(getFunctions(activeFirebaseApp(), 'europe-west6'), name)(payload).then((r) => r.data);
  }

  // ---- authors ----
  public async links(journalKey: string): Promise<GuestLinkView[]> {
    return (await this.call<{ links: GuestLinkView[] }>('manageJournalGuest', { journalKey, action: 'list' })).links;
  }

  /**
   * Creates (or reuses) the person's guest link. `email`, when given, is stored for a person who has none yet
   * (an existing address is kept); a malformed one is refused with `invalid-argument` before anything is written.
   */
  public async createLink(journalKey: string, personKey: string, email?: string): Promise<GuestLinkView> {
    const payload = email === undefined ? { journalKey, action: 'create', personKey } : { journalKey, action: 'create', personKey, email };
    return (await this.call<{ link: GuestLinkView }>('manageJournalGuest', payload)).link;
  }

  /** Creates the links for all members of a group who are no guests yet; nobody gets a mail. */
  public async addGroup(journalKey: string, groupKey: string): Promise<GroupGuestsView> {
    return this.call<GroupGuestsView>('manageJournalGuest', { journalKey, action: 'addGroup', groupKey });
  }

  public async setExpiry(journalKey: string, personKey: string, expiresAt: string | null): Promise<GuestLinkView> {
    return (await this.call<{ link: GuestLinkView }>('manageJournalGuest', { journalKey, action: 'expiry', personKey, expiresAt })).link;
  }

  public async revoke(journalKey: string, personKey: string): Promise<GuestLinkView> {
    return (await this.call<{ link: GuestLinkView }>('manageJournalGuest', { journalKey, action: 'revoke', personKey })).link;
  }

  /** Lets a blocked guest in again with their latest link; a past end date is cleared. */
  public async restore(journalKey: string, personKey: string): Promise<GuestLinkView> {
    return (await this.call<{ link: GuestLinkView }>('manageJournalGuest', { journalKey, action: 'restore', personKey })).link;
  }

  /** Blocks the guest's link for good and makes a new one. */
  public async renew(journalKey: string, personKey: string): Promise<GuestLinkView> {
    return (await this.call<{ link: GuestLinkView }>('manageJournalGuest', { journalKey, action: 'renew', personKey })).link;
  }

  /** The evaluated visits of the journal's guests (`journalGuestAccess`; authors only). */
  public access(journalKey: string): Promise<GuestAccessView> {
    return this.call<GuestAccessView>('journalGuestAccess', { journalKey });
  }

  /** What changed since the last notice, the proposed text and who would receive it (plan 8). */
  public previewNotice(journalKey: string): Promise<NoticePreview> {
    return this.call<NoticePreview>('manageJournalGuest', { journalKey, action: 'previewNotice' });
  }

  /** `bannerImageKey` (1.234): a photo of the journal in place of the layout's banner; '' = the layout's own. */
  public async sendNotice(journalKey: string, notice: NoticeToSend): Promise<{ email: number }> {
    const { subject, text, bannerImageKey, layout, personKeys } = notice;
    return (await this.call<{ sent: { email: number } }>('manageJournalGuest', { journalKey, action: 'sendNotice', subject, text, bannerImageKey, layout, ...(personKeys ? { personKeys } : {}) })).sent;
  }

  /** The notice as the first guest will see it, in the chosen or the journal's mail layout (1.234); nothing is sent. */
  public async renderNotice(journalKey: string, notice: NoticeToSend): Promise<string> {
    const { subject, text, bannerImageKey, layout, personKeys } = notice;
    return (await this.call<{ html: string }>('manageJournalGuest', { journalKey, action: 'renderNotice', subject, text, bannerImageKey, layout, ...(personKeys ? { personKeys } : {}) })).html;
  }

  /** The email of every author and guest of the journal, '' when a person has none (spec 1.154 §9; authors only). */
  public async people(journalKey: string): Promise<JournalPersonEmail[]> {
    return (await this.call<{ people: JournalPersonEmail[] }>('manageJournalGuest', { journalKey, action: 'people' })).people;
  }

  /** Whether a person of the tenant has an email (the address itself is never returned); for a guest about to be added. */
  public async hasEmail(journalKey: string, personKey: string): Promise<boolean> {
    return (await this.call<{ hasEmail: boolean }>('manageJournalGuest', { journalKey, action: 'hasEmail', personKey })).hasEmail;
  }

  /**
   * Invites a guest named by email alone (spec 1.232 §5.7): the server makes (or, for a vault reader, reuses) a
   * small person, creates the link and mails it. The answer is the link's url only — it never says whether the
   * email was known — so the link, with the guest's person key, is read back from `list` by that url, tried
   * again after 0.5, 1 and 2 s. When it still cannot be read, the invite has gone out all the same: the error is
   * an {@link InviteUnlistedError} carrying the url (the guests sheet adds the guest when its list loads next).
   */
  public async invite(journalKey: string, email: string, firstName: string, lastName: string): Promise<GuestLinkView> {
    const { link: url } = await this.call<{ link: string }>('manageJournalGuest', { journalKey, action: 'invite', email, firstName, lastName });
    for (const wait of INVITE_LIST_RETRIES_MS) {
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        const link = (await this.links(journalKey)).find((l) => l.url === url);
        if (link) return link;
      } catch (error) {
        console.warn('JournalGuestService.invite: the link list could not be read', error);
      }
    }
    throw new InviteUnlistedError(url);
  }

  /**
   * Archives a guest person created by `invite` once nothing uses it (spec 1.232 §5.7). The server only does so
   * when the person's link in THIS journal is already revoked: call it after `revoke`. A kept person is no error.
   */
  public async release(journalKey: string, personKey: string): Promise<void> {
    await this.call<unknown>('manageJournalGuest', { journalKey, action: 'release', personKey });
  }

  /** The title of each page address (at most 20) as guests see it, '' when they do not see the page (spec 1.243). */
  public async checkPages(journalKey: string, urls: string[]): Promise<{ url: string; title: string }[]> {
    return (await this.call<{ pages: { url: string; title: string }[] }>('manageJournalGuest', { journalKey, action: 'checkPages', urls })).pages;
  }

  // ---- guests (link code) ----
  public view(journalKey: string, code: string): Promise<GuestJournalView> {
    return this.call<GuestJournalView>('journalGuest', { journalKey, code, action: 'view' });
  }

  /** A page of the journal's list; `permission-denied` with the message `page` when it cannot be shown (any more), `unavailable` when reading failed. */
  public async page(journalKey: string, code: string, pageKey: string): Promise<GuestPageView> {
    return (await this.call<{ page: GuestPageView }>('journalGuest', { journalKey, code, action: 'page', pageKey })).page;
  }

  /** The «Eisberge» layer of the guest map: the icebergs of the journal's tenant (spec 2.122). */
  public icebergs(journalKey: string, code: string): Promise<IcebergsRes> {
    return this.call<IcebergsRes>('journalGuest', { journalKey, code, action: 'icebergs' });
  }

  /**
   * A guest action. `comment` takes `parentKey` (`section.<key>` / `image.<key>`) and `text`; `react`/`unreact` take
   * `parentKey` and `emoji`; the server finds the footprint and refuses a parent whose switch is off. `footprintKey` only
   * for the old `like`/`unlike`/footprint `comment`.
   */
  public act(journalKey: string, code: string, action: 'comment' | 'deleteComment' | 'react' | 'unreact' | 'like' | 'unlike' | 'settings' | 'mute' | 'unmute' | 'leave',
    extra: { footprintKey?: string; parentKey?: string; emoji?: string; commentKey?: string; text?: string; channel?: GuestChannel } = {}): Promise<void> {
    return this.call<unknown>('journalGuest', { journalKey, code, action, ...extra }).then(() => undefined);
  }

  /**
   * A guest invites another person, who gets a link of their own by email. Refused with `resource-exhausted` (`invite-limit`)
   * after too many in a day and with `failed-precondition` for somebody whose access has ended: only an author lets them in.
   */
  public async inviteByGuest(journalKey: string, code: string, person: { email: string; firstName: string; lastName: string }): Promise<void> {
    const { email, firstName, lastName } = person;
    await this.call<unknown>('journalGuest', { journalKey, code, action: 'invite', email, firstName, lastName });
  }

  /**
   * Tells the server that the guest opened the page (`visit`) or a footprint (`open`). `visit` takes `marks`, footprint
   * key → `mark` of `view` (at most 500, more is refused), and answers what is new or changed; else both lists are empty.
   */
  public async report(journalKey: string, code: string, action: 'visit' | 'open',
    device: { deviceId: string; os: string; browser: string }, footprintKey?: string, marks?: Record<string, string>): Promise<GuestChangesView> {
    const { deviceId, os, browser } = device;
    const footprint = footprintKey === undefined ? {} : { footprintKey };
    const seen = marks === undefined ? {} : { marks };
    const answer = await this.call<{ changes?: GuestChangesView }>('journalGuest', { journalKey, code, action, deviceId, os, browser, ...footprint, ...seen });
    return answer.changes ?? { new: [], changed: [] };
  }
}

/** Waits before each read of the link list after an invite: at once, then 0.5, 1 and 2 s. */
const INVITE_LIST_RETRIES_MS = [0, 500, 1000, 2000];

/** The invite went out (person, link, mail), but its link could not be read back: no guest record was written. */
export class InviteUnlistedError extends Error {
  public readonly code = 'invite-unlisted';
  public constructor(public readonly url: string) {
    super('invited link not listed');
  }
}

/** The callable error code without the `functions/` prefix, e.g. `permission-denied`; the reason in its message. */
export function guestErrorOf(error: unknown): { code: string; message: string } {
  const e = error as { code?: unknown; message?: unknown } | undefined;
  return {
    code: typeof e?.code === 'string' ? e.code.replace(/^functions\//, '') : 'unknown',
    message: typeof e?.message === 'string' ? e.message : '',
  };
}
