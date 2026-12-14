import { Injectable, inject } from '@angular/core';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { Observable } from 'rxjs';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import {
  SecurityActivityCollection, SecurityEventCollection, SecurityEventHistoryCollection,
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
}
