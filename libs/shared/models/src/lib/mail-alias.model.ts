import { DEFAULT_KEY, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel } from './base.model';

/** `redirection` forwards one address to a few targets; `mailingList` is used when the targets are many or mutable. */
export type MailAliasKind = 'redirection' | 'mailingList';

/**
 * Where the alias stands against the mail provider.
 * - `pending`: not yet pushed, or the targets changed
 * - `active`: provider matches the targets
 * - `unconfirmed`: provider is waiting for targets to confirm (see `unconfirmedCount`)
 * - `error`: see `error` / `errorDetail`
 * - `disabled`: the source no longer wants an alias; kept until the provider copy is removed
 */
export type MailAliasState = 'pending' | 'active' | 'unconfirmed' | 'error' | 'disabled';

/** Why a sync failed. */
export type MailAliasError = 'no-target' | 'no-mail-hosting' | 'address-taken' | 'provider';

/**
 * Sync state of one managed alias of a responsibility or group (spec 1.186).
 * Written by Cloud Functions only. Doc id = `mailAliasDocId(sourceKey)`, so one row per source.
 */
export class MailAliasModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false; // required by OkrModel; alias rows are never archived

  /** the published address, e.g. praesident@club.ch */
  public address = '';
  public localPart = '';
  public domain = '';

  /** `responsibility.<okey>` or `group.<okey>`: the record this alias belongs to */
  public sourceKey = '';
  public kind: MailAliasKind = 'redirection';

  /** id of the alias / mailing list at the mail provider; `''` until created */
  public providerId = '';
  /** hash of the sorted target addresses last pushed; a different hash means a new push */
  public targetsHash = '';

  public state: MailAliasState = 'pending';
  public error?: MailAliasError;
  public errorDetail = '';
  public unconfirmedCount = 0;
  /** ISO timestamp of the last sync attempt */
  public lastSyncAt = '';

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const MailAliasCollection = 'mailAliases';
export const MailAliasModelName = 'mailAlias';

/** Document id of the alias of a source: `responsibility.abc` becomes `responsibility_abc`. */
export function mailAliasDocId(sourceKey: string): string {
  return sourceKey.replace(/\./g, '_');
}
