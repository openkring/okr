import { AddressModel, AllocationDirection, AllocationSubjectType } from '@okr/shared-models';
import { collectedTenants } from '@okr/shared-util-core';

import { TenantConfigMeta } from './tenant-switcher.util';

/**
 * The channels whose transfer to another tenant is a deliberate decision (spec 1.47 §2).
 *
 * Deliberately NOT derived from `CHANNEL_SENSITIVITY_FLOOR`: `dob` has the floor `registered`
 * since the §A2 amendment (D-P4-8), so a floor-based split would file a birthdate under
 * "Kontaktdaten". The floor answers who may see a datum INSIDE a tenant; this list answers
 * whether handing it to ANOTHER tenant needs a conscious click. Two different questions.
 */
export const SENSITIVE_ALLOCATION_CHANNELS: readonly string[] = ['ssn', 'dob', 'dod', 'bankaccount'];

/** One tenant tile in either column. */
export interface AllocationTile {
  readonly tenantId: string;
  readonly label: string;
  readonly logoUrl: string;
  readonly isCurrent: boolean;
  /** False for the acting tenant's own tile — it must not leave the left column (D-TA-4). */
  readonly draggable: boolean;
}

export interface AllocationLists {
  readonly current: AllocationTile[];
  readonly available: AllocationTile[];
}

/** One checkbox row in the confirmation dialog. */
export interface AllocationAddressItem {
  readonly okey: string;
  readonly channel: string;
  readonly value: string;
  readonly isFavorite: boolean;
}

export interface AllocationAddressGroups {
  readonly contact: AllocationAddressItem[];
  readonly sensitive: AllocationAddressItem[];
}

/**
 * One candidate for the new account's `loginEmail` — an email address of the person, plus
 * whether Firebase Auth already knows it.
 *
 * `hasAccount` is the whole reason this type exists. A Firebase identity belongs to exactly
 * one tenant (`UserModel.tenants` — "user has always exactly one tenant"), and an email names
 * at most one Auth identity, so an address that already carries an account cannot become a
 * second login WITH THAT EMAIL. Since spec 1.71 §5.3 it is offered anyway: when the account
 * belongs to another person (a parent and a child sharing one mailbox), `openAccount` opens
 * the new account with a Benutzername and a synthetic login address. The flag no longer
 * withholds the option — the dialog shows a hint instead.
 */
export interface AllocationEmailOption {
  readonly okey: string;
  readonly email: string;
  readonly isFavorite: boolean;
  readonly hasAccount: boolean;
}

function toTile(tenantId: string, currentTenantId: string, configs: Map<string, TenantConfigMeta>): AllocationTile {
  const cfg = configs.get(tenantId);
  const isCurrent = tenantId === currentTenantId;
  return {
    tenantId,
    label: cfg?.appName?.trim() || tenantId,
    logoUrl: cfg?.logoUrl ?? '',
    isCurrent,
    draggable: !isCurrent,
  };
}

/**
 * Left column = the person's tenants (own tenant first, then alphabetically by label);
 * right column = every configured tenant the person does not have yet.
 *
 * A person tenant with no `app-config` document still gets a tile, labelled by its id — the
 * document is the naming source, not the membership source, and hiding the tile would hide a
 * membership the admin needs to see.
 */
export function splitTenants(
  personTenants: readonly string[],
  allTenantIds: readonly string[],
  currentTenantId: string,
  configs: Map<string, TenantConfigMeta>,
): AllocationLists {
  const owned = new Set(personTenants.filter((t) => !!t));
  const byLabel = (a: AllocationTile, b: AllocationTile) => a.label.localeCompare(b.label);

  const current = [...owned]
    .map((t) => toTile(t, currentTenantId, configs))
    .sort((a, b) => (a.isCurrent !== b.isCurrent ? (a.isCurrent ? -1 : 1) : byLabel(a, b)));

  const available = allTenantIds
    .filter((t) => !!t && !owned.has(t))
    .map((t) => toTile(t, currentTenantId, configs))
    .sort(byLabel);

  return { current, available };
}

/** The human-readable value of an address, per channel. */
function addressValue(a: AddressModel): string {
  switch (a.addressChannel) {
    case 'email':       return a.email;
    case 'phone':       return a.phone;
    case 'web':         return a.url;
    case 'bankaccount': return a.iban;
    case 'ssn':         return a.ssn;
    case 'dob':         return a.dob;
    case 'dod':         return a.dod;
    case 'postal':      return [a.streetName, a.streetNumber, a.zipCode, a.city].filter(Boolean).join(' ');
    default:            return a.addressChannelLabel || a.addressChannel;
  }
}

/**
 * Blocks 2 and 3 of the confirmation dialog. Archived addresses never travel — they are not
 * part of the person's live vault and `getActiveAddresses` excludes them everywhere else too.
 */
export function groupAddressesForConsent(addresses: readonly AddressModel[]): AllocationAddressGroups {
  const contact: AllocationAddressItem[] = [];
  const sensitive: AllocationAddressItem[] = [];

  for (const a of addresses) {
    if (a.isArchived) continue;
    const item: AllocationAddressItem = {
      okey: a.okey,
      channel: a.addressChannel,
      value: addressValue(a),
      isFavorite: a.isFavorite,
    };
    (SENSITIVE_ALLOCATION_CHANNELS.includes(a.addressChannel) ? sensitive : contact).push(item);
  }
  return { contact, sensitive };
}

/**
 * The addresses a dialog may offer for `targetTenantId`, per direction.
 *
 * A GRANT offers what the target does NOT carry yet. On a first allocation that is every
 * active address of the actor; on a top-up (the target already has the person) it is exactly
 * the gap — offering a checkbox for something the target already holds would promise a
 * transfer the server correctly skips as a no-op.
 *
 * A REVOKE offers only what the target DOES carry but did not enter itself (D-TA-3, spec
 * 1.193): tenant A must not appear to be able to take away what tenant B collected itself.
 * Mirrors `buildAllocationPlan`'s `collectedByTarget` rejection.
 *
 * The caller passes its own active, actor-visible addresses; this function only applies the
 * target-side half of the filter.
 */
export function eligibleAddresses(
  addresses: readonly AddressModel[],
  targetTenantId: string,
  direction: AllocationDirection,
): AddressModel[] {
  return direction === 'grant'
    ? addresses.filter((a) => !a.tenants.includes(targetTenantId))
    : addresses.filter((a) => a.tenants.includes(targetTenantId) && !collectedTenants(a).includes(targetTenantId));
}

/** Whether a tile may be dropped in the given direction. Grants are always fine; only the
 * acting tenant's own tile may never be revoked (D-TA-4). */
export function isDropAllowed(tile: AllocationTile, direction: AllocationDirection): boolean {
  return direction === 'grant' || tile.draggable;
}

/**
 * The person's email addresses as account candidates, favourites first.
 *
 * `takenEmails` comes from `getAllocationEmails` (Firebase Auth is the only authority on
 * which emails already have an account — a `users/{uid}` document may be missing while the
 * Auth account exists, and it is the Auth side that decides whether `createUser` collides).
 * Compared case-insensitively, because Firebase Auth treats addresses that way and an admin
 * who typed `Eva@…` in one tenant would otherwise get a duplicate offered here.
 */
export function buildEmailOptions(
  addresses: readonly AddressModel[],
  takenEmails: readonly string[],
): AllocationEmailOption[] {
  const taken = new Set(takenEmails.map(e => e.trim().toLowerCase()).filter(Boolean));
  return addresses
    .filter(a => !a.isArchived && a.addressChannel === 'email' && !!a.email?.trim())
    .map(a => ({
      okey: a.okey,
      email: a.email.trim(),
      isFavorite: a.isFavorite,
      hasAccount: taken.has(a.email.trim().toLowerCase()),
    }))
    .sort((a, b) => (a.isFavorite !== b.isFavorite ? (a.isFavorite ? -1 : 1) : a.email.localeCompare(b.email)));
}

/**
 * The email addresses that could become the login of a new account: the ones the admin has
 * ticked for transfer. An address that already has an account stays in the list (spec 1.71
 * §5.3) — it becomes a Benutzername login, and `hasAccount` drives the dialog's hint.
 *
 * Ticked, not merely present: the target tenant must actually receive the address it is
 * supposed to log in with. An account whose `loginEmail` names an address the target tenant
 * never got would be a login the tenant cannot see, support, or correct.
 */
export function eligibleLoginEmails(
  selectedAddressKeys: readonly string[],
  options: readonly AllocationEmailOption[],
): AllocationEmailOption[] {
  const selected = new Set(selectedAddressKeys);
  return options.filter(o => selected.has(o.okey));
}

/**
 * Keep the admin's pick while it stays eligible, otherwise fall back to the first FREE
 * candidate (favourite first, by the ordering of `buildEmailOptions`), and only then to the
 * first taken one. Unticking the chosen address must not leave a stale `loginEmail` pointing
 * at an address that is no longer travelling, and the default must not turn a real-email
 * login into a Benutzername login while a free address is available.
 */
export function resolveLoginEmail(chosen: string, eligible: readonly AllocationEmailOption[]): string {
  if (eligible.length === 0) return '';
  if (eligible.some(o => o.email === chosen)) return chosen;
  return (eligible.find(o => !o.hasAccount) ?? eligible[0]).email;
}

/**
 * What differs between the three allocation cards (D-TA-7).
 *
 * Everything else on the card — the two columns, the consent dialog, the top-up rule — is the
 * same for all three, which is why this table is the whole of the per-model branch on the
 * client. The callable has the matching branch on the collection.
 */
export interface AllocationSubjectMeta {
  readonly modelType: AllocationSubjectType;
  /** Whether the subject has an `addresses` vault at all. Resources do not. */
  readonly hasAddresses: boolean;
  /**
   * Whether a grant may also open a user account in the target tenant. Persons only: an
   * account belongs to a natural person, and `openAccount` resolves the login from an email
   * address of that person.
   */
  readonly canOpenAccount: boolean;
}

export const ALLOCATION_SUBJECTS: Record<AllocationSubjectType, AllocationSubjectMeta> = {
  person:   { modelType: 'person',   hasAddresses: true,  canOpenAccount: true },
  org:      { modelType: 'org',      hasAddresses: true,  canOpenAccount: false },
  resource: { modelType: 'resource', hasAddresses: false, canOpenAccount: false },
};
