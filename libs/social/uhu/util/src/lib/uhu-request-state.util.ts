import { UhuHelperModel, UhuRequestModel, UhuRequestState } from '@okr/shared-models';

export type UhuActor = 'requester' | 'helper';
export type UhuRequestAction = 'accept' | 'decline' | 'cancel' | 'done' | 'thank' | 'rate' | 'report';

export const UHU_LIMITS = {
  requesterOpen: 3,
  helperOpen: 10,
  expireDays: 7,
  remindDaysBefore: 2,
  closeAfterDays: 30,
  ratingBatchMin: 2,
  ratingMaxWaitDays: 14,
  ratingsVisibleFrom: 3,
} as const;

/** Actions offered in the ActionSheet, in the fixed order accept, decline, cancel, done, thank, rate, report. */
export function getUhuRequestActions(request: UhuRequestModel, actor: UhuActor, isRated: boolean): UhuRequestAction[] {
  const actions: UhuRequestAction[] = [];
  const state = request.state;
  if (state === 'requested' && actor === 'helper') actions.push('accept', 'decline');
  if ((state === 'requested' || state === 'accepted') && actor === 'requester') actions.push('cancel');
  if (state === 'accepted') actions.push('done');
  if (actor === 'requester' && (state === 'done' || state === 'paid' || state === 'closed')) {
    if (!request.thankedAt) actions.push('thank');
    if (!isRated) actions.push('rate');
  }
  actions.push('report');
  return actions;
}

export function applyUhuTransition(request: UhuRequestModel, action: 'decline' | 'cancel' | 'done', now: string): UhuRequestModel {
  const copy = Object.assign(new UhuRequestModel(), request);
  if (action === 'decline') {
    copy.state = 'declined';
    copy.answeredAt = now;
  } else if (action === 'cancel') {
    copy.state = 'cancelled';
  } else {
    copy.state = 'done';
    copy.doneAt = now;
  }
  return copy;
}

/** The state changes a client may write directly; `accept` is a callable (it creates the chat). */
export function isClientTransition(from: UhuRequestState, to: UhuRequestState, actor: UhuActor): boolean {
  if (from === 'requested' && to === 'declined') return actor === 'helper';
  if ((from === 'requested' || from === 'accepted') && to === 'cancelled') return actor === 'requester';
  return from === 'accepted' && to === 'done';
}

export type UhuSendCheck = 'ok' | 'self' | 'paused' | 'otherTenant' | 'tooManyOpen' | 'helperFull';

export function checkSendRequest(input: {
  requesterPersonKey: string;
  requesterTenant: string;
  helper: UhuHelperModel;
  requesterOpen: number;
  helperOpen: number;
}): UhuSendCheck {
  const { helper } = input;
  if (helper.personKey === input.requesterPersonKey) return 'self';
  if (helper.isPaused) return 'paused';
  if (helper.level === '2ls' && !helper.tenants.includes(input.requesterTenant)) return 'otherTenant';
  if (input.requesterOpen >= UHU_LIMITS.requesterOpen) return 'tooManyOpen';
  if (input.helperOpen >= UHU_LIMITS.helperOpen) return 'helperFull';
  return 'ok';
}
