import { inject, Injectable } from '@angular/core';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { UhuReportTarget, UhuRequestModel } from '@okr/shared-models';
import type { UhuSignedVideo } from '@okr/social-uhu-util';

/**
 * `sendUhuRequest` refuses with `HttpsError('failed-precondition', <code>)` (`self`, `paused`, `otherTenant`,
 * `tooManyOpen`, `helperFull`); the client SDK raises it as a FirebaseError with code
 * `functions/failed-precondition` and the code as message. That refusal becomes `{ error: code }` for the
 * store's toast mapping; every other error is rethrown.
 */
export function sendRefusalOf(error: unknown): { error: string } | undefined {
  const e = error as { code?: unknown; message?: unknown } | null;
  if (e?.code !== 'functions/failed-precondition') return undefined;
  return { error: typeof e.message === 'string' ? e.message : '' };
}

/** A person with `roles.uhuModerator`, as the operator's list shows them. */
export interface UhuModeratorView {
  personKey: string;
  name: string;
  tenantId: string;
}

/** A signed upload of an entry video (`prepareUhuEntryVideoUpload`). */
export interface UhuEntryVideoUpload {
  path: string;
  uploadUrl: string;
  contentType: string;
  maxBytes: number;
}

/** A partner as the operator's picker lists it. */
export interface UhuPartnerView {
  partnerKey: string;
  name: string;
}

/** The PUT of a signed upload failed: `status` is the HTTP status, 0 for a network error or abort. */
export class UhuVideoUploadError extends Error {
  constructor(public readonly status: number) {
    super(`UHU video upload failed (${status}).`);
    this.name = 'UhuVideoUploadError';
  }
}

/** `httpsCallable` wrappers of the UHU functions. Errors (HttpsError) propagate to the caller. */
@Injectable({ providedIn: 'root' })
export class UhuCallablesService {
  private readonly env = inject(ENV);

  private get functions() {
    const fns = getFunctions(activeFirebaseApp(), 'europe-west6');
    if (this.env.useEmulators) {
      try { connectFunctionsEmulator(fns, 'localhost', 5001); } catch { /* already connected */ }
    }
    return fns;
  }

  private async call<I, O>(name: string, payload: I): Promise<O> {
    const { data } = await httpsCallable<I, O>(this.functions, name)(payload);
    return data;
  }

  public async sendRequest(request: UhuRequestModel): Promise<{ key: string } | { error: string }> {
    try {
      return await this.call<UhuRequestModel, { key: string }>('sendUhuRequest', { ...request });
    } catch (error) {
      const refusal = sendRefusalOf(error);
      if (refusal) return refusal;
      throw error;
    }
  }

  public accept(key: string): Promise<{ matrixRoomId: string }> {
    return this.call('acceptUhuRequest', { key });
  }

  public thank(key: string, note: string): Promise<{ ok: boolean }> {
    return this.call('thankUhuHelp', { key, note });
  }

  public rate(key: string, stars: number, text: string): Promise<{ ok: boolean }> {
    return this.call('rateUhuHelp', { key, stars, text });
  }

  public async isRated(key: string): Promise<boolean> {
    const state = await this.call<{ key: string }, { isRated: boolean }>('getUhuRequestState', { key });
    return state.isRated;
  }

  public moderate(input: { target: UhuReportTarget; targetKey: string; reportKey: string; action: 'hide' | 'dismiss' }): Promise<{ ok: boolean }> {
    return this.call('moderateUhu', input);
  }

  public thankEntry(key: string, note: string): Promise<{ ok: boolean }> {
    return this.call('thankUhuEntry', { key, note });
  }

  public rateEntry(key: string, stars: number, text: string): Promise<{ ok: boolean }> {
    return this.call('rateUhuEntry', { key, stars, text });
  }

  public getEntryState(key: string): Promise<{ isRated: boolean; isThanked: boolean }> {
    return this.call('getUhuEntryState', { key });
  }

  /**
   * Moderator: approve an entry in review (published) or return it (draft + `note`, up to `UHU_REVIEW_NOTE_MAX`).
   * Approve carries `fingerprint` (`uhuEntryFingerprint` of the version the moderator read); a changed entry is refused.
   */
  public reviewEntry(input: { key: string; action: 'approve' | 'reject'; note?: string; fingerprint?: string }): Promise<{ ok: boolean }> {
    return this.call('reviewUhuEntry', input);
  }

  /** Operator only: grant or take away `roles.uhuModerator` of a person. */
  public setModerator(personKey: string, on: boolean): Promise<{ ok: boolean }> {
    return this.call('setUhuModerator', { personKey, on });
  }

  /** Operator only: the partner mark of a helper; `partnerKey` '' clears it. */
  public setHelperPartner(helperKey: string, partnerKey: string): Promise<{ ok: boolean }> {
    return this.call('setUhuHelperPartner', { helperKey, partnerKey });
  }

  /**
   * Operator only: the moderators of every club. The users rules let an admin list only the users of their own
   * tenant, so a moderator of another club is unreadable for a client; the function reads them (Admin SDK).
   */
  public async listModerators(): Promise<UhuModeratorView[]> {
    const result = await this.call<Record<string, never>, { moderators: UhuModeratorView[] }>('listUhuModerators', {});
    return result.moderators;
  }

  /** The author of an entry: a signed PUT URL for a new video file of that entry. */
  public prepareEntryVideoUpload(key: string, fileName: string, size: number): Promise<UhuEntryVideoUpload> {
    return this.call('prepareUhuEntryVideoUpload', { key, fileName, size });
  }

  /** Signed poster and MP4 URLs of an entry's uploaded video. */
  public signEntryVideo(key: string): Promise<UhuSignedVideo> {
    return this.call('signUhuEntryVideo', { key });
  }

  /** Operator only: the active partners, by display name. */
  public async listPartners(): Promise<UhuPartnerView[]> {
    const result = await this.call<Record<string, never>, { partners: UhuPartnerView[] }>('listUhuPartners', {});
    return result.partners;
  }

  /**
   * Upload a video file for an entry: prepare, then PUT to the signed URL. Resolves the storage path (for the entry's
   * `videoDocumentKey`) only after a 2xx.
   */
  public async uploadEntryVideo(key: string, file: File): Promise<string> {
    const upload = await this.prepareEntryVideoUpload(key, file.name, file.size);
    await this.putSignedUpload(upload.uploadUrl, file, upload.contentType, upload.maxBytes);
    return upload.path;
  }

  /**
   * PUT the file to a V4-signed upload URL. Both headers are part of the signature: any other Content-Type, or a
   * missing content-length-range, and GCS answers 403. The URL is never logged (a write credential until it expires).
   */
  private putSignedUpload(uploadUrl: string, file: File, contentType: string, maxBytes: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', uploadUrl);
      xhr.setRequestHeader('Content-Type', contentType);
      xhr.setRequestHeader('x-goog-content-length-range', `0,${maxBytes}`);
      // Signed with the URL: the upload may only create the object, never overwrite it.
      xhr.setRequestHeader('x-goog-if-generation-match', '0');
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new UhuVideoUploadError(xhr.status)));
      xhr.onerror = () => reject(new UhuVideoUploadError(0));
      xhr.onabort = () => reject(new UhuVideoUploadError(0));
      xhr.send(file);
    });
  }
}
