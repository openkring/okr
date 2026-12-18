// apps/functions/src/uhu/entry-video.ts
//
// Uploaded videos of library entries (spec 1.188 phase B, §10). The file lives in the private bucket at
// `uhu/library/<entryKey>/<uuid>.(mp4|mov|webm)`; the entry's `videoDocumentKey` holds that path.
//   - prepareUhuEntryVideoUpload: the entry's author (not hidden, not archived, with a non-archived 1LS profile — the
//     rules' `uhuLibraryAuthorOk`) gets a signed v4 PUT URL for a NEW server-named path, bound to the content type
//     and to UHU_VIDEO_MAX_BYTES, valid 15 minutes. No Firestore write: the client stores the path in the entry
//     with its next save (the rules bind it to the entry's own folder). The private bucket refuses any direct
//     client write under `uhu/`.
//   - signUhuEntryVideo: signed imgix poster + MP4 URLs (the album's POSTER_PARAMS / MP4_PARAMS, 6 h window).
//     Who may play: canSignUhuEntryVideo (moderator > author > reader); a reader must be a UHU caller.
//     The stored path is re-checked against the entry's own folder before signing (defence in depth).
// Replaced, archived and deleted files are removed by onUhuLibraryWritten; uploads never referenced by an entry
// are reaped by the nightly uhuMaintenance after 48 h.

import { randomUUID } from 'node:crypto';
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';

import { UhuHelperCollection, UhuLibraryCollection } from '@okr/shared-models';
import {
  canSignUhuEntryVideo, isUhuEntryVideoPath, uhuEntryVideoPath, uhuVideoExtension, UHU_VIDEO_MAX_BYTES, type UhuVideoExtension,
} from '@okr/social-uhu-util';

import { IMGIX_PRIVATE_HOST, imgixPrivateToken, signImgixUrl } from '../_storage/imgix-sign';
import { privateBucket } from '../_storage/private-bucket';
import { checkRateLimit } from '../matrix-simple/shared';
import { MP4_PARAMS, POSTER_PARAMS, windowExpiry } from '../video/video-sign.util';
import { readKey, readText, REGION, requireAuthUid, requireUhuCaller, isUhuModeratorUserData } from './shared';

import { onSecureCall } from '../_shared/secure-call';
const PREPARE_FN = 'prepareUhuEntryVideoUpload';
const SIGN_FN = 'signUhuEntryVideo';
/** The signed PUT stays valid for 15 minutes. */
const UPLOAD_WINDOW_MS = 15 * 60 * 1000;

const CONTENT_TYPES: Record<UhuVideoExtension, string> = { mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };

export interface UhuEntryVideoUpload {
  path: string;
  uploadUrl: string;
  contentType: string;
  maxBytes: number;
}

export interface UhuEntryVideoPlayback {
  posterUrl: string;
  url: string;
  expires: number;
}

/**
 * A signed PUT URL for a new video of the caller's own entry. The client uploads with exactly
 * `Content-Type: <contentType>` and `x-goog-content-length-range: 0,<maxBytes>`, then saves `path` as the entry's
 * `videoDocumentKey`.
 */
export async function handlePrepareUhuEntryVideoUpload(request: CallableRequest<Record<string, unknown>>): Promise<UhuEntryVideoUpload> {
  const uid = requireAuthUid(request);
  const caller = await requireUhuCaller(uid);
  checkRateLimit(uid, PREPARE_FN, 20);
  const key = readKey(request.data?.['key'], 'key');
  const fileName = readText(request.data?.['fileName'], 'fileName', { max: 255, required: true });
  const size = request.data?.['size'];
  const ext = uhuVideoExtension(fileName);
  if (!ext) throw new HttpsError('invalid-argument', 'videoType');
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0 || size > UHU_VIDEO_MAX_BYTES) {
    throw new HttpsError('invalid-argument', 'videoSize');
  }

  const db = getFirestore();
  const entry = (await db.collection(UhuLibraryCollection).doc(key).get()).data();
  if (!entry) throw new HttpsError('not-found', 'Entry not found.');
  if (entry['authorPersonKey'] !== caller.personKey) throw new HttpsError('permission-denied', 'Not the author.');
  if (entry['isArchived'] === true || entry['state'] === 'hidden') throw new HttpsError('permission-denied', 'Entry is not editable.');
  const helper = (await db.collection(UhuHelperCollection).doc(caller.personKey).get()).data();
  if (!helper || helper['level'] !== '1ls' || helper['isArchived'] === true) {
    throw new HttpsError('permission-denied', 'No UHU profile.');
  }

  const path = uhuEntryVideoPath(key, randomUUID(), ext);
  const contentType = CONTENT_TYPES[ext];
  const [uploadUrl] = await privateBucket().file(path).getSignedUrl({
    version: 'v4',
    action: 'write',
    expires: Date.now() + UPLOAD_WINDOW_MS,
    contentType,
    // Create-only: generation 0 means «no object here yet», so the URL cannot overwrite a file once it exists
    // (for example an approved video replaced within the upload window).
    extensionHeaders: { 'x-goog-content-length-range': `0,${UHU_VIDEO_MAX_BYTES}`, 'x-goog-if-generation-match': '0' },
  });
  logger.info(`${PREPARE_FN}: prepared an upload for entry ${key}`, { size });
  return { path, uploadUrl, contentType, maxBytes: UHU_VIDEO_MAX_BYTES };
}

/** Signed imgix poster and MP4 URLs of an entry's uploaded video, for whoever may see the entry. */
export async function handleSignUhuEntryVideo(request: CallableRequest<Record<string, unknown>>): Promise<UhuEntryVideoPlayback> {
  const uid = requireAuthUid(request);
  checkRateLimit(uid, SIGN_FN, 60);
  const key = readKey(request.data?.['key'], 'key');

  const db = getFirestore();
  const [userSnap, entrySnap] = await Promise.all([
    db.collection('users').doc(uid).get(),
    db.collection(UhuLibraryCollection).doc(key).get(),
  ]);
  const entry = entrySnap.data();
  if (!entry) throw new HttpsError('not-found', 'Entry not found.');
  const user = userSnap.data();
  const personKey = typeof user?.['personKey'] === 'string' ? user['personKey'] : '';
  const access = canSignUhuEntryVideo(
    {
      state: entry['state'] as never,
      isArchived: entry['isArchived'] === true,
      authorPersonKey: typeof entry['authorPersonKey'] === 'string' ? entry['authorPersonKey'] : '',
    },
    { personKey, isModerator: isUhuModeratorUserData(user) },
  );
  if (!access) throw new HttpsError('permission-denied', 'Not allowed to play this video.');
  if (access === 'reader') await requireUhuCaller(uid);

  const path = entry['videoDocumentKey'];
  if (typeof path !== 'string' || !isUhuEntryVideoPath(key, path)) throw new HttpsError('not-found', 'No video.');
  const [exists] = await privateBucket().file(path).exists();
  if (!exists) throw new HttpsError('not-found', 'No video.');

  const token = imgixPrivateToken.value();
  const expires = windowExpiry(Date.now());
  const expSeconds = Math.floor(expires / 1000);
  return {
    posterUrl: signImgixUrl(IMGIX_PRIVATE_HOST, token, path, { ...POSTER_PARAMS, expires: expSeconds }),
    url: signImgixUrl(IMGIX_PRIVATE_HOST, token, path, { ...MP4_PARAMS, expires: expSeconds }),
    expires,
  };
}

export const prepareUhuEntryVideoUpload = onSecureCall('prepareUhuEntryVideoUpload',
  { cors: true, region: REGION, enforceAppCheck: true },
  handlePrepareUhuEntryVideoUpload,
);

export const signUhuEntryVideo = onSecureCall('signUhuEntryVideo',
  { cors: true, region: REGION, enforceAppCheck: true, secrets: [imgixPrivateToken] },
  handleSignUhuEntryVideo,
);
