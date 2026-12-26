import { Signal, signal } from '@angular/core';

import { isGuestBrowserId, isSameVisit } from '@okr/travel-journal-util';

const DEVICE_KEY = 'okr-journal-guest-device';
const NOTICE_KEY = 'okr-journal-guest-notice';

/** Reports of the guest page (opened, footprint opened) and the notice about them. A failed report is dropped silently. */
export class JournalGuestVisits {
  private readonly open$ = signal(false);
  private personKey?: string;
  private lastAt?: string; // time of the last report; none before the first visit

  public readonly noticeOpen: Signal<boolean> = this.open$.asReadonly();

  public constructor(
    private readonly send: (action: 'visit' | 'open', footprintKey?: string) => Promise<void>,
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

  public visit(): void {
    this.report('visit');
  }

  public open(footprintKey: string): void {
    this.report('open', footprintKey);
  }

  /** The page is visible again: a new visit when the last report is more than 30 minutes ago. */
  public visible(): void {
    if (this.lastAt && !isSameVisit(this.lastAt, new Date().toISOString())) this.visit();
  }

  private report(action: 'visit' | 'open', footprintKey?: string): void {
    this.lastAt = new Date().toISOString();
    this.send(action, footprintKey).catch(() => undefined);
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
