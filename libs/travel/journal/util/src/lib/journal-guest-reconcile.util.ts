import { DEFAULT_LABEL } from '@okr/shared-constants';
import type { AvatarInfo } from '@okr/shared-models';

/** A name as the guests sheet knows it: typed in the name modal, or read from a person the client can see. */
export interface GuestName { firstName: string; lastName: string }

/** Whether a person has no link, only blocked ones, or one that is not blocked (it may have run out). */
export type HeldLinkState = 'none' | 'blocked' | 'open';

/** The state of a person's links for «Gäste verwalten», with the `link` that is not blocked. */
export function heldGuestLink<T extends { personKey: string; revokedAt?: string }>(links: T[], personKey: string): { state: HeldLinkState; link?: T } {
  const own = links.filter((l) => l.personKey === personKey);
  const link = own.filter((l) => !l.revokedAt).pop();
  if (link) return { state: 'open', link };
  return { state: own.length > 0 ? 'blocked' : 'none' };
}

/**
 * The person keys of live (unrevoked) guest links that have no entry in `journal.guests` (spec 1.232 §5.7). An
 * email invite whose guest record was never written (the link list could not be read back) would otherwise leave
 * a mailed guest the author can neither see nor block. In link order, each person once.
 */
export function guestLinksWithoutRow(links: { personKey: string; revokedAt?: string }[], guestKeys: string[]): string[] {
  const listed = new Set(guestKeys);
  const missing: string[] = [];
  for (const link of links) {
    if (!link.personKey || link.revokedAt || listed.has(link.personKey)) continue;
    listed.add(link.personKey);
    missing.push(link.personKey);
  }
  return missing;
}

/**
 * Splits the live links without a guest entry (spec 1.232 §5.7, final review): only a link of this session's own
 * email invite (`invitedUrls`, the invite whose link could not be read back) is `write` — added to `journal.guests`.
 * Every other one is `show` only: a row the author can still block or revoke, never written, because this device's
 * view of `journal.guests` may be stale (another author's removal, a renamed guest) and the write replaces the array.
 */
export function splitGuestLinksWithoutRow(links: { personKey: string; revokedAt?: string; url?: string }[], guestKeys: string[],
  invitedUrls: ReadonlySet<string>): { write: { personKey: string; url: string }[]; show: string[] } {
  const missing = new Set(guestLinksWithoutRow(links, guestKeys));
  const write: { personKey: string; url: string }[] = [];
  const show: string[] = [];
  for (const personKey of missing) {
    const url = links.find((l) => l.personKey === personKey && !l.revokedAt && !!l.url && invitedUrls.has(l.url))?.url;
    if (url) write.push({ personKey, url });
    else show.push(personKey);
  }
  return { write, show };
}

/** The guest entry to add for such a link: the name typed in this session, else a known person's, else `placeholder`. */
export function reconciledGuest(personKey: string, typed: GuestName | undefined, known: GuestName | undefined, placeholder: string): AvatarInfo {
  const named = (n: GuestName | undefined) => !!n && (n.firstName.trim() !== '' || n.lastName.trim() !== '');
  const name = named(typed) ? typed : named(known) ? known : undefined;
  return {
    key: personKey, name1: name?.firstName ?? '', name2: name ? name.lastName : placeholder,
    label: DEFAULT_LABEL, modelType: 'person', type: '', subType: '',
  };
}
