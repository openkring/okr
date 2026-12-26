import { Signal, signal } from '@angular/core';

import { GuestAlbumFootprint, guestSignedUrls, guestUrlsExpired } from './journal-guest-album.util';
import { guestMarksOf } from './journal-guest-badge.util';
import { isSameVisit } from './journal-guest-device.util';

/** What the visits read of a loaded view. */
export interface GuestVisitView {
  footprints: (GuestAlbumFootprint & { key: string; mark?: string; date: string; time: string })[];
}

/** The footprints that are new or changed since the guest's previous visit, by key. */
export interface GuestVisitChanges { new: string[]; changed: string[] }

/** The page as the visits need it. */
export interface GuestVisitPage<V extends GuestVisitView> {
  /** Fetches the view; rejects when that fails. */
  load(): Promise<V>;
  shown(): V | undefined;
  show(view: V): void;
  /** Whether showing this view would take something from under the reader's eyes. Asked with the shown view first: true then means that no view may be shown now. */
  disturbs(view: V): boolean;
  send(action: 'visit' | 'open', footprintKey?: string, marks?: Record<string, string>): Promise<GuestVisitChanges>;
}

/** A request that waited longer (the device slept) is not shared, and its view is too old to report its marks. */
const REQUEST_MAX_MS = 60_000;

/**
 * The visits of a guest on a page that stays open: when one is reported, with which marks, and when the view is loaded
 * again. Marks always belong to a view that was loaded just now, as old ones would overwrite newer ones of the guest's
 * other device. When no fresh view can be had (offline, or it would disturb the reader), the visit goes out without
 * marks, and `catchUp` sends them later. A report that fails is dropped silently.
 */
export class GuestVisitCycle<V extends GuestVisitView> {
  private readonly begun$ = signal(false);
  private readonly changes$ = signal<GuestVisitChanges>({ new: [], changed: [] });
  private lastAt = ''; // time of the last report, or of the visit about to be reported; none before the first visit
  /** Counts the visits with marks: only the answer to the last one counts. */
  private markedVisits = 0;
  /** A visit was reported, or is about to be, whose marks have not been sent. */
  private marksOwed = false;
  /** Counts the requests for the view; an answer older than the shown view is dropped. */
  private lastRequest = 0;
  private shownRequest = 0;
  private running?: { since: number; fresh: Promise<boolean> };

  /** The first visit is reported. */
  public readonly begun: Signal<boolean> = this.begun$.asReadonly();
  /**
   * The badges. Only the answer to a visit with marks replaces them; a failed call leaves them. When the server took the
   * call but could not record the visit, it answers with empty lists, and the badges go.
   */
  public readonly changes: Signal<GuestVisitChanges> = this.changes$.asReadonly();

  public constructor(private readonly page: GuestVisitPage<V>) {}

  /** Loads the view and shows it, whatever the guest has open; rejects unless a later view is shown by then. */
  public async load(): Promise<void> {
    const request = ++this.lastRequest;
    try {
      const view = await this.page.load();
      if (request > this.shownRequest) this.show(view, request);
    } catch (error) {
      if (request > this.shownRequest) throw error;
    }
  }

  /** The first visit, once. `fresh`: the shown view was loaded just now; not so in a tab that was opened in the background. */
  public begin(fresh: boolean): void {
    if (this.begun$()) return;
    this.begun$.set(true);
    this.lastAt = new Date().toISOString(); // as in `resume`
    this.marksOwed = true;
    if (fresh) void this.sendOwedMarks();
    else void this.visitAgain();
  }

  /** The page is visible again: a new visit when the last report is more than 30 minutes ago. */
  public resume(): void {
    const now = new Date().toISOString();
    if (!this.begun$()) return this.begin(false);
    if (isSameVisit(this.lastAt, now)) return this.catchUp();
    this.lastAt = now; // at once: a second event before the report must not start another visit
    void this.visitAgain();
  }

  /** Loads the view again when marks are owed or signed addresses have run out; also for a reload that had to wait for the reader. */
  public catchUp(): void {
    const urls = () => guestSignedUrls(this.page.shown()?.footprints ?? []);
    if (this.marksOwed || guestUrlsExpired(urls(), Date.now())) void this.reload().then((fresh) => (fresh ? this.sendOwedMarks() : undefined));
  }

  public open(footprintKey: string): void {
    void this.report('open', footprintKey);
  }

  private async visitAgain(): Promise<void> {
    this.marksOwed = true;
    if (await this.reload()) await this.sendOwedMarks();
    else if (this.marksOwed) await this.report('visit'); // else the visit went out with its marks while this one waited
  }

  /** Reports a visit with the marks of the shown view, a fresh one; nothing when another caller of the same reload did so. */
  private async sendOwedMarks(): Promise<void> {
    if (!this.marksOwed) return;
    this.marksOwed = false;
    const marks = guestMarksOf(this.page.shown()?.footprints ?? []);
    const visit = marks ? ++this.markedVisits : 0;
    const answer = await this.report('visit', undefined, marks);
    if (answer && marks && visit === this.markedVisits) this.changes$.set(answer);
  }

  private report(action: 'visit' | 'open', footprintKey?: string, marks?: Record<string, string>): Promise<GuestVisitChanges | undefined> {
    this.lastAt = new Date().toISOString();
    return this.page.send(action, footprintKey, marks).catch(() => undefined);
  }

  /** One reload at a time, shared by all who ask for it; whether a fresh view is shown now. */
  private reload(): Promise<boolean> {
    const since = Date.now();
    if (this.running && since - this.running.since <= REQUEST_MAX_MS) return this.running.fresh;
    const running = { since, fresh: this.loadQuietly(since).finally(() => { if (this.running === running) this.running = undefined; }) };
    this.running = running;
    return running.fresh;
  }

  /** Without the guest noticing: a failure or a view that would disturb leaves the old one. */
  private async loadQuietly(since: number): Promise<boolean> {
    const shown = this.page.shown();
    if (!shown || this.page.disturbs(shown)) return false;
    const request = ++this.lastRequest;
    try {
      const view = await this.page.load();
      if (Date.now() - since > REQUEST_MAX_MS) return false;
      if (request < this.shownRequest) return true; // the guest wrote something meanwhile: that view is newer
      if (this.page.disturbs(view)) return false;
      this.show(view, request);
      return true;
    } catch {
      return false;
    }
  }

  private show(view: V, request: number): void {
    this.shownRequest = request;
    this.page.show(view);
  }
}
