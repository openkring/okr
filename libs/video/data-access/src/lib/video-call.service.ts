import { computed, Injectable, inject, signal } from '@angular/core';
import { Observable, map } from 'rxjs';

import { activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { CallCollection, CallModel } from '@okr/shared-models';
import {
  AnswerVideoCallRequest, AnswerVideoCallResponse, InviteToVideoCallRequest, InviteToVideoCallResponse,
  LeaveVideoCallRequest, LeaveVideoCallResponse, RejoinVideoCallRequest, RejoinVideoCallResponse,
  StartVideoCallRequest, StartVideoCallResponse,
} from '@okr/video-util';

/**
 * Client side of ad-hoc video calls (spec 1.187 §5–§6): the five callables (App Check enforced,
 * `europe-west6`) and the two listeners on `calls`. Every callable's response is passed through unchanged:
 * a refusal is `{ ok: false, reason }`; network, App Check or auth errors throw — the caller decides how to
 * show them.
 *
 * Same convention as `OnlineMeetingService`: a dynamic `import('firebase/functions')`, so the service is safe
 * to construct during SSR and the functions SDK is not bound into the eager bundle by this file.
 */
@Injectable({ providedIn: 'root' })
export class VideoCallService {
  private readonly firestoreService = inject(FirestoreService);

  /** Call views open on this device (`JitsiCallModal`, every origin); a counter, so an overlap never reads «free». */
  private readonly openCallViews = signal(0);
  /** A call view is open on this device: the ringing host shows no ringing screen over it (ruling R13). */
  public readonly inCall = computed(() => this.openCallViews() > 0);

  /** `JitsiCallModal` opened. Pair every call with exactly one `callViewClosed()`. */
  public callViewOpened(): void {
    this.openCallViews.update((n) => n + 1);
  }

  public callViewClosed(): void {
    this.openCallViews.update((n) => Math.max(0, n - 1));
  }

  public start(input: StartVideoCallRequest): Promise<StartVideoCallResponse> {
    return this.call<StartVideoCallRequest, StartVideoCallResponse>('startVideoCall', input);
  }

  public answer(callId: string, accept: boolean): Promise<AnswerVideoCallResponse> {
    return this.call<AnswerVideoCallRequest, AnswerVideoCallResponse>('answerVideoCall', { callId, accept });
  }

  public invite(callId: string, inviteeKeys: string[]): Promise<InviteToVideoCallResponse> {
    return this.call<InviteToVideoCallRequest, InviteToVideoCallResponse>('inviteToVideoCall', { callId, inviteeKeys });
  }

  public rejoin(callId: string): Promise<RejoinVideoCallResponse> {
    return this.call<RejoinVideoCallRequest, RejoinVideoCallResponse>('rejoinVideoCall', { callId });
  }

  public leave(callId: string): Promise<LeaveVideoCallResponse> {
    return this.call<LeaveVideoCallRequest, LeaveVideoCallResponse>('leaveVideoCall', { callId });
  }

  /**
   * The calls that ring for `personKey` in this tenant's app. The query is the one the `calls` read rule
   * allows (`participantKeys array-contains` me, state ringing or active — composite index in
   * `firestore.indexes.json`); the rule has no tenant clause (a person is global), so the tenant and the
   * «still ringing for me» checks are made here.
   */
  public watchRingingCalls(personKey: string, tenantId: string): Observable<CallModel[]> {
    return this.firestoreService.searchData<CallModel>(CallCollection, [
      { key: 'participantKeys', operator: 'array-contains', value: personKey },
      { key: 'state', operator: 'in', value: ['ringing', 'active'] },
    ], 'none').pipe(
      map((calls) => calls.filter((c) => c.tenants?.includes(tenantId) && c.ringingKeys?.includes(personKey))),
    );
  }

  /** One call, live — for the status strip of the call view. `undefined` when it is gone or not readable. */
  public watchCall(callId: string): Observable<CallModel | undefined> {
    // readObject: CallModel is no OkrModel (no isArchived — calls are removed by TTL); okey is set here instead
    return this.firestoreService.readObject<CallModel>(CallCollection, callId).pipe(
      map((call) => call ? { ...call, okey: callId } : undefined),
    );
  }

  private async call<Req, Res>(name: string, data: Req): Promise<Res> {
    const { getFunctions, httpsCallable } = await import('firebase/functions');
    const fn = httpsCallable<Req, Res>(getFunctions(activeFirebaseApp(), 'europe-west6'), name);
    return (await fn(data)).data;
  }
}
