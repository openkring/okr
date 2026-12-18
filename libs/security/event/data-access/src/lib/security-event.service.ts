import { Injectable, inject, signal } from '@angular/core';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { Observable } from 'rxjs';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import type { SecurityLockSnapshot } from '@okr/security-event-util';
import {
  SecurityActivityCollection, SecurityEventCollection, SecurityEventHistoryCollection, SecurityLockCollection,
} from '@okr/shared-models';
import type {
  SecurityActivityModel, SecurityEventHistoryEntry, SecurityEventModel,
} from '@okr/shared-models';

import { securityActivityQuery, securityEventListQuery, securityEventOpenQuery, type SecurityEventQueryFilter } from './security-event.query';

/** Actions of the `handleSecurityEvent` callable (spec 1.228 §6.2). */
export type SecurityEventAction =
  'acknowledge' | 'falsePositive' | 'note' | 'forceLogout' | 'disableAccount' | 'legalHold' | 'releaseHold' | 'verify';

export interface HandleSecurityEventRequest {
  eventKey: string;
  action: SecurityEventAction;
  note?: string;
}

/**
 * `{ ok: true }`; for `verify` `{ ok, brokenAt? }`: brokenAt is the 1-based number of the first bad entry
 * (as in its id 000001…); a missing tail reports the number after the last entry.
 */
export interface HandleSecurityEventResponse {
  ok: boolean;
  brokenAt?: number;
}

export interface SetSecurityLockRequest {
  readOnly: boolean;
  /** 1 to 500 characters */
  reason: string;
}

export interface SetSecurityLockResponse {
  ok: boolean;
  /** false when that state held already: the new reason was not stored */
  changed: boolean;
}

export interface ExportSecurityReportRequest {
  eventKeys: string[];
}

export interface ExportSecurityReportResponse {
  path: string;
  /** of the ZIP */
  sha256: string;
  sizeBytes: number;
  /** signed link that downloads the ZIP, valid for 5 minutes */
  downloadUrl: string;
  expiresAt: string;
}

/** As long as the function may run (timeoutSeconds 300); the default of the SDK is 70 s. */
const REPORT_TIMEOUT_MS = 300_000;

/** A case-history entry with its document id (`000001`…). */
export type SecurityEventHistoryRow = SecurityEventHistoryEntry & { okey: string };

/**
 * Reads of the security event detection (spec 1.228) and the operator actions. Firestore lets only the operator
 * read these collections; nobody writes them from the client — every change goes through `handleSecurityEvent`.
 */
@Injectable({ providedIn: 'root' })
export class SecurityEventService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);

  private readonly _isReportRunning = signal(false);
  /** true while a forensic report is being made; here, so that it also holds after the detail was closed and opened again */
  public readonly isReportRunning = this._isReportRunning.asReadonly();

  private get functions() {
    const fns = getFunctions(activeFirebaseApp(), 'europe-west6');
    if (this.env.useEmulators) {
      try { connectFunctionsEmulator(fns, 'localhost', 5001); } catch { /* already connected */ }
    }
    return fns;
  }

  /** The events matching the server part of the filter, newest first. */
  public list(filter: SecurityEventQueryFilter): Observable<SecurityEventModel[]> {
    return this.firestoreService.searchData<SecurityEventModel>(SecurityEventCollection, securityEventListQuery(filter), 'createdAt', 'desc');
  }

  /** Every open event, for the header counts. */
  public listOpen(): Observable<SecurityEventModel[]> {
    return this.firestoreService.searchData<SecurityEventModel>(SecurityEventCollection, securityEventOpenQuery(), 'createdAt', 'desc');
  }

  /** One event, live (the deep link and the detail after an action). */
  public read(eventKey: string): Observable<SecurityEventModel | undefined> {
    return this.firestoreService.readModel<SecurityEventModel>(SecurityEventCollection, eventKey);
  }

  /** The case history of an event, newest first. */
  public history(eventKey: string): Observable<SecurityEventHistoryRow[]> {
    return this.firestoreService.searchData<SecurityEventHistoryRow>(
      `${SecurityEventCollection}/${eventKey}/${SecurityEventHistoryCollection}`, [], 'at', 'desc');
  }

  /** The activities of a uid in the ISO window [from, to], newest first. */
  public activities(uid: string, from: string, to: string): Observable<SecurityActivityModel[]> {
    return this.firestoreService.searchData<SecurityActivityModel>(SecurityActivityCollection, securityActivityQuery('uid', uid, from, to), 'at', 'desc');
  }

  /** The activities of an ip in the ISO window [from, to], newest first (anonymous events). */
  public activitiesByIp(ip: string, from: string, to: string): Observable<SecurityActivityModel[]> {
    return this.firestoreService.searchData<SecurityActivityModel>(SecurityActivityCollection, securityActivityQuery('ip', ip, from, to), 'at', 'desc');
  }

  /** Runs an operator action; throws the callable's error (code `functions/<code>`). */
  public async handle(req: HandleSecurityEventRequest): Promise<HandleSecurityEventResponse> {
    const callable = httpsCallable<HandleSecurityEventRequest, HandleSecurityEventResponse>(this.functions, 'handleSecurityEvent');
    const result = await callable(req);
    return result.data;
  }

  /** The project write lock, live, with what is needed to tell «no lock» from «could not be read» (`securityLockStateOf`). */
  public lock(): Observable<SecurityLockSnapshot> {
    return this.firestoreService.searchDataWithMeta<SecurityLockSnapshot['items'][number]>(SecurityLockCollection, [], 'none');
  }

  /** Locks every client write of the project, or opens them again; throws the callable's error. */
  public async setLock(req: SetSecurityLockRequest): Promise<SetSecurityLockResponse> {
    const callable = httpsCallable<SetSecurityLockRequest, SetSecurityLockResponse>(this.functions, 'setSecurityLock');
    return (await callable(req)).data;
  }

  /** Makes the forensic report of an event; undefined when one is being made already. Throws the callable's error. */
  public async exportReport(eventKey: string): Promise<ExportSecurityReportResponse | undefined> {
    if (this._isReportRunning()) return undefined;
    this._isReportRunning.set(true);
    try {
      const callable = httpsCallable<ExportSecurityReportRequest, ExportSecurityReportResponse>(
        this.functions, 'exportSecurityReport', { timeout: REPORT_TIMEOUT_MS });
      return (await callable({ eventKeys: [eventKey] })).data;
    } finally {
      this._isReportRunning.set(false);
    }
  }

  /**
   * Downloads the file behind a signed link. The link answers with `Content-Disposition: attachment`, so navigating the
   * same tab leaves the page in place. It needs neither a user gesture (a `window.open` after the await is blocked) nor a
   * CSP entry or CORS (a fetch would). The native app hands the link to the in-app browser.
   */
  public async downloadReport(downloadUrl: string): Promise<void> {
    if (Capacitor.isNativePlatform()) await Browser.open({ url: downloadUrl });
    else window.location.assign(downloadUrl);
  }
}
