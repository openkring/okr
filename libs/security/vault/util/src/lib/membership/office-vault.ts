import { ResponsibilityModel } from '@okr/shared-models';

import { vaultGroupHolderUnsupported, vaultMembersOfResponsibility } from './membership';

const responsibleKey = (r: ResponsibilityModel): string =>
  r.responsibleAvatar?.modelType === 'person' ? r.responsibleAvatar.key ?? '' : '';

/**
 * Whether an office row offers «Tresor» to the signed-in person (§10.1, R25(7)): its members (the
 * responsible holder and an active delegate) and admins. Never for a group holder (phase 1, §6.1).
 */
export function officeVaultOffered(r: ResponsibilityModel, me: string, isAdmin: boolean, today: string): boolean {
  if (!me || vaultGroupHolderUnsupported(r)) return false;
  return isAdmin || vaultMembersOfResponsibility(r, today).includes(me);
}

/**
 * What «Tresor» on an office does: open its vault when the person can see one, else offer creation to
 * whoever the rules let create it — the responsible holder, or an admin (who also needs a backup key; the
 * store refuses that case with «noBackupKey»). A delegate cannot create it.
 */
export function officeVaultAction(r: ResponsibilityModel, me: string, isAdmin: boolean, hasVault: boolean): 'open' | 'create' | 'none' {
  if (!me || vaultGroupHolderUnsupported(r)) return 'none';
  if (hasVault) return 'open';
  return isAdmin || responsibleKey(r) === me ? 'create' : 'none';
}

/** Prefix of an office vault's doc id; see {@link officeVaultKey}. */
export const OFFICE_VAULT_KEY_PREFIX = 'office_';

/**
 * The fixed doc id of a responsibility's office vault (ruling R32, §6.5 «one vault per owner»):
 * `office_<responsibilityKey>`. A second create then hits the existing doc and the rules deny it (the
 * create rule binds the id to `ownerKey`). '' when the key cannot be part of a doc id or of the AAD
 * (empty, `/`, `|`, `.`/`..`, or too long).
 */
export function officeVaultKey(responsibilityKey: string): string {
  const k = responsibilityKey ?? '';
  if (!k || k === '.' || k === '..' || k.includes('/') || k.includes('|') || k.length > 200) return '';
  return OFFICE_VAULT_KEY_PREFIX + k;
}

/** Prefix of a personal vault's doc id; see {@link personalVaultKey}. */
export const PERSONAL_VAULT_KEY_PREFIX = 'person_';

/**
 * The fixed doc id of a person's own vault (I3, §6.5 «one vault per owner»): `person_<personKey>`. The create
 * rule binds the id to `ownerKey`, so a person cannot squat `office_<k>` with a personal vault and a second
 * personal vault (two tabs, a failed list read) meets the first and is denied. '' for a key that cannot be part
 * of a doc id or of the AAD.
 */
export function personalVaultKey(personKey: string): string {
  const k = personKey ?? '';
  if (!k || k === '.' || k === '..' || k.includes('/') || k.includes('|') || k.length > 200) return '';
  return PERSONAL_VAULT_KEY_PREFIX + k;
}
