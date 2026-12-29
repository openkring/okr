import type { CongratsModel } from '@okr/shared-models';

/** Large enough for a drawn animation or a photo, small enough for one callable request (base64 adds a third). */
export const MAX_CONGRATS_FILE_BYTES = 5 * 1024 * 1024;

const EXTENSIONS = new Map([
  ['text/html', 'html'], ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif'], ['image/svg+xml', 'svg'],
]);

export interface CongratsCaller {
  uid: string;
  personKey: string;
  tenants: readonly string[];
}

type Card = Partial<CongratsModel>;

/** The owner of a delivered card. */
export function isCongratsOwner(card: Card, caller: CongratsCaller): boolean {
  return card.delivered === true && caller.personKey !== '' && card.recipientKey === caller.personKey;
}

/** The read rule of `congrats` in firestore.rules: author, recipient once delivered, and whom the recipient chose. */
export function mayReadCongrats(card: Card, caller: CongratsCaller): boolean {
  if (card.authorUid === caller.uid || isCongratsOwner(card, caller)) return true;
  if (card.delivered !== true) return false;
  return (caller.personKey !== '' && (card.sharedWith ?? []).includes(caller.personKey))
    || (!!card.sharedTenant && caller.tenants.includes(card.sharedTenant));
}

/** Only the author, and only as long as the card is not delivered. */
export function mayUploadCongrats(card: Card, caller: CongratsCaller): boolean {
  return card.authorUid === caller.uid && card.delivered !== true;
}

export function congratsFolder(tenantId: string, key: string): string {
  return `tenant/${tenantId}/congrats/${key}/`;
}

/** The checked content of an upload, or the reason it is refused. */
export function parseCongratsUpload(fileType: unknown, data: unknown): { bytes: Buffer; fileType: string; extension: string } | string {
  const extension = typeof fileType === 'string' ? EXTENSIONS.get(fileType) : undefined;
  if (typeof fileType !== 'string' || !extension) return 'unsupported file type';
  if (typeof data !== 'string' || data === '') return 'no content';
  if (data.length > Math.ceil(MAX_CONGRATS_FILE_BYTES / 3) * 4) return 'file too large';
  const bytes = Buffer.from(data, 'base64');
  return bytes.length === 0 ? 'no content' : { bytes, fileType, extension };
}
