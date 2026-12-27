// apps/functions/src/contract/reap-contract-previews.ts
import { logger } from 'firebase-functions/v2';

import { privateBucket } from '../_storage/private-bucket';

/** The link to a preview is valid for ten minutes, so a day later nobody needs the file (spec 1.246). */
const PREVIEW_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The only files that this job may delete. The saved files of a contract are below `contracts/`. */
const PREVIEW_PATH = /^tenant\/[^/]+\/contract-previews\/[^/]+$/;

export function isExpiredPreview(path: string, updatedMs: number, nowMs: number): boolean {
  return PREVIEW_PATH.test(path) && updatedMs > 0 && nowMs - updatedMs > PREVIEW_MAX_AGE_MS;
}

/** Nightly job: deletes the previews of contracts that are older than a day. */
export async function runContractPreviewReap(): Promise<void> {
  const [files] = await privateBucket().getFiles({ prefix: 'tenant/', matchGlob: 'tenant/*/contract-previews/*' });
  const now = Date.now();

  let deleted = 0;
  for (const file of files) {
    if (!isExpiredPreview(file.name, Date.parse(file.metadata.updated ?? ''), now)) continue;
    try {
      await file.delete({ ignoreNotFound: true });
      deleted += 1;
    } catch (error) {
      // one stubborn file must not stop the sweep; it is retried on the next run
      logger.warn(`reapContractPreviews: could not reap "${file.name}"`, error);
    }
  }
  logger.info(`reapContractPreviews: deleted ${deleted} preview(s) of ${files.length} scanned`);
}
