import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';

import { safeErrorCode } from '../_shared/error-code';
import { privateBucket } from '../_storage/private-bucket';
import { congratsFolder } from './access';

/**
 * The key of a birthday card contains the key of its person, and so does every path below it. An error of the
 * storage names that path and would be logged with it: these functions pass on the code only.
 */
export async function withoutDetails<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new HttpsError('internal', `The card could not be processed (${safeErrorCode(error)}).`);
  }
}

/** Removes all files of a deleted card. Rejects when that failed, so that the trigger runs again. */
export async function removeCardFiles(tenantId: string, cardKey: string): Promise<void> {
  await withoutDetails(() => privateBucket().deleteFiles({ prefix: congratsFolder(tenantId, cardKey) }));
  logger.info('onCongratsDeleted: removed the files of a card');
}
