import { Signal, signal } from '@angular/core';

import { GuestChangesView } from '@okr/travel-journal-data-access';
import { isGuestBrowserId, isSameVisit } from '@okr/travel-journal-util';

const DEVICE_KEY = 'okr-journal-guest-device';
const NOTICE_KEY = 'okr-journal-guest-notice';

/**
 * Reports of the guest page (opened, footprint opened), what they say is new or changed, and the notice about them.
 * A failed report is dropped silently.
 */
export class JournalGuestVisits {
  private readonly open$ = signal(false);
  private personKey?: string;
  private lastAt?: string; // time of the last report; none before the first visit
  private readonly changes$ = signal<GuestChangesView>({ new: [], changed: [] });
  /** Counts the visits with marks: only the answer to the last one counts. */
  private markedVisits = 0;

  public readonly noticeOpen: Signal<boolean> = this.open$.asReadonly();
  /** The badges. They stay until the next visit with marks is answered; only such an answer knows them. */
  public readonly changes: Signal<GuestChangesView> = this.changes$.asReadonly();

  public constructor(
    private readonly send: (action: 'visit' | 'open', footprintKey?: string, marks?: Record<string, string>) => Promise<GuestChangesView>,
    private readonly storage: Storage | undefined,
  ) {}

  /** The loaded view names the guest: the notice opens unless this guest closed it in this browser. */
  public guest(personKey: string): void {
    if (this.personKey === personKey) return; // a reload of the view: a notice closed without storage stays closed
    this.personKey = personKey;
    this.open$.set(readItem(this.storage, noticeKey(personKey)) === null);
  }

  public closeNotice(): void {
    this.open$.set(false);
    if (this.personKey) writeItem(this.storage, noticeKey(this.personKey), '1');
  }

  /** `marks`: the content marks of a view that was loaded just now, never of an old one. Resolves to the badges to show. */
  public async visit(marks?: Record<string, string>): Promise<GuestChangesView> {
    const visit = marks ? ++this.markedVisits : 0;
    const answer = await this.report('visit', undefined, marks);
    if (answer && marks && visit === this.markedVisits) this.changes$.set(answer);
    return this.changes$();
  }

  public open(footprintKey: string): void {
    void this.report('open', footprintKey);
  }

  /** The page is visible again: whether that is a new visit, the last report being more than 30 minutes ago. The caller reports it. */
  public startsAgain(): boolean {
    const now = new Date().toISOString();
    if (!this.lastAt || isSameVisit(this.lastAt, now)) return false;
    this.lastAt = now; // at once: a second look before the report must not start another visit
    return true;
  }

  private report(action: 'visit' | 'open', footprintKey?: string, marks?: Record<string, string>): Promise<GuestChangesView | undefined> {
    this.lastAt = new Date().toISOString();
    return this.send(action, footprintKey, marks).catch(() => undefined);
  }
}

/** The random ID of this browser; without storage a new one per call, so the caller keeps it. */
export function guestBrowserId(storage: Storage | undefined): string {
  const stored = readItem(storage, DEVICE_KEY);
  if (isGuestBrowserId(stored)) return stored;
  const id = crypto.randomUUID();
  writeItem(storage, DEVICE_KEY, id);
  return id;
}

/** Per person: every guest of a shared browser sees the notice. */
function noticeKey(personKey: string): string {
  return `${NOTICE_KEY}.${personKey}`;
}

function readItem(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeItem(storage: Storage | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // private mode or a full storage: the value lasts while the page is open
  }
}
