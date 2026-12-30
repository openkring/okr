import { CongratsModel, UserModel } from '@okr/shared-models';
import { DateFormat, getFullName, getTodayStr, isType } from '@okr/shared-util-core';

export type CongratsListId = 'my' | 'authored';

/** The file types of a card, as the server accepts them (apps/functions/src/congrats/access.ts). */
export const CONGRATS_MIME_TYPES = ['text/html', 'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml'];
export const MAX_CONGRATS_FILE_BYTES = 5 * 1024 * 1024;

export function isCongrats(value: unknown, tenantId: string): value is CongratsModel {
  return isType(value, new CongratsModel(tenantId));
}

/** An empty card of the signed-in author. */
export function newCongrats(tenantId: string, author: UserModel): CongratsModel {
  const card = new CongratsModel(tenantId);
  card.authorUid = author.okey;
  card.authorKey = author.personKey;
  card.authorName = getFullName(author.firstName, author.lastName);
  card.createdAt = getTodayStr(DateFormat.StoreDateTime);
  return card;
}

/** The card belongs to the recipient from its delivery on. */
export function isCongratsOwner(card: CongratsModel | undefined, personKey: string | undefined): boolean {
  return !!card && !!personKey && card.delivered === true && card.recipientKey === personKey;
}

/** The author may change and delete a card only until it is delivered. */
export function isCongratsEditable(card: CongratsModel | undefined, uid: string | undefined): boolean {
  return !!card && !!uid && card.delivered !== true && card.authorUid === uid;
}

/** One card per key, the newest first. */
export function mergeCongrats(lists: readonly (readonly CongratsModel[])[]): CongratsModel[] {
  const byKey = new Map(lists.flat().map(card => [card.okey, card]));
  return [...byKey.values()].sort((a, b) => b.date.localeCompare(a.date) || a.okey.localeCompare(b.okey));
}

/** The card that greets next in this app: the oldest delivered one of the app that was not on screen yet and is not too late. */
export function nextGreeting(cards: readonly CongratsModel[], tenantId: string, alreadyShown: ReadonlySet<string>, today: string): CongratsModel | undefined {
  return cards.filter(card => card.delivered === true && card.tenants.includes(tenantId) && !card.shownAt && !alreadyShown.has(card.okey)
    && (!card.showUntil || card.showUntil >= today))
    .sort((a, b) => a.date.localeCompare(b.date))[0];
}

/** `sharedTenant` after a change of «everyone in this app»; what the owner allowed in another app stays. */
export function sharedTenantAfter(current: string, everyone: boolean, tenantId: string): string {
  if (everyone) return tenantId;
  return current === tenantId ? '' : current;
}

/** The mime type of a picked file, also when the browser does not name one; '' = not allowed. */
export function congratsFileType(file: { name: string; type: string; size: number }): string {
  if (file.size === 0 || file.size > MAX_CONGRATS_FILE_BYTES) return '';
  const type = file.type || (/\.html?$/i.test(file.name) ? 'text/html' : '');
  return CONGRATS_MIME_TYPES.includes(type) ? type : '';
}

/** A file name that every system accepts. */
export function congratsFileName(card: Pick<CongratsModel, 'title'>): string {
  const name = card.title.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60).trim();
  return `${name || 'card'}.html`;
}
