import type { AvatarInfo } from '@okr/shared-models';

/** A name as the guests sheet knows it: typed in the name modal, or read from a person the client can see. */
export interface GuestName { firstName: string; lastName: string }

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

/** The guest entry to add for such a link: the name typed in this session, else a known person's, else `placeholder`. */
export function reconciledGuest(personKey: string, typed: GuestName | undefined, known: GuestName | undefined, placeholder: string): AvatarInfo {
  const named = (n: GuestName | undefined) => !!n && (n.firstName.trim() !== '' || n.lastName.trim() !== '');
  const name = named(typed) ? typed : named(known) ? known : undefined;
  return {
    key: personKey, name1: name?.firstName ?? '', name2: name ? name.lastName : placeholder,
    label: '', modelType: 'person', type: '', subType: '',
  };
}
