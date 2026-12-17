import { AvatarInfo, GeminiControlDoc, GeminiUsageDoc, GeminiWarning } from '@okr/shared-models';
import { OPERATOR_TENANT_ID, geminiLimitChf, geminiLimitReached, usdToChf } from '@okr/shared-util-core';
import { warningsToClaim } from './usage.util';

export type GeminiControlRequest =
  | { action: 'budget'; budgetChf: number }
  | { action: 'block' }
  | { action: 'unblock'; limitChf?: number };

/** The highest amount an operator can enter, as budget or as raised limit. */
export const MAX_CHF = 10_000;

/** 'amount': an amount outside what is allowed here. 'limit-needed': the limit is reached, a higher one must be given. */
export class ControlError extends Error {
  constructor(public readonly reason: 'amount' | 'limit-needed') {
    super(reason);
    this.name = 'ControlError';
  }
}

/** The request is not one of the three shapes. */
export class RequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestError';
  }
}

function isAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_CHF;
}

function keysOnly(data: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(data).some((key) => !allowed.includes(key))) throw new RequestError('unknown field');
}

/** Strict: an unknown action, an unknown field or a wrong type is a RequestError. */
export function parseControlRequest(data: unknown): GeminiControlRequest {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new RequestError('request must be an object');
  const req = data as Record<string, unknown>;
  switch (req['action']) {
    case 'budget':
      keysOnly(req, ['action', 'budgetChf']);
      if (!isAmount(req['budgetChf'])) throw new RequestError('budgetChf must be a number above 0 and at most 10000');
      return { action: 'budget', budgetChf: req['budgetChf'] };
    case 'block':
      keysOnly(req, ['action']);
      return { action: 'block' };
    case 'unblock':
      keysOnly(req, ['action', 'limitChf']);
      if (req['limitChf'] === undefined) return { action: 'unblock' };
      if (!isAmount(req['limitChf'])) throw new RequestError('limitChf must be a number above 0 and at most 10000');
      return { action: 'unblock', limitChf: req['limitChf'] };
    default:
      throw new RequestError('unknown action');
  }
}

/** A missing or legacy document, filled up. */
export function controlWithDefaults(control: Partial<GeminiControlDoc> | undefined): GeminiControlDoc {
  return {
    budgetChf: control?.budgetChf ?? 0,
    raisedLimitChf: control?.raisedLimitChf ?? 0,
    raisedMonth: control?.raisedMonth ?? '',
    manualBlock: control?.manualBlock ?? false,
    blockedAt: control?.blockedAt ?? '',
    usdChf: control?.usdChf ?? 0,
    usdChfDate: control?.usdChfDate ?? '',
  };
}

/**
 * The control document after the request. Pure; `month` is the UTC month, `at` a StoreDateTime. A repeated block or
 * unblock returns an equal document. After `unblock` the status calculation of askGemini says active.
 */
export function nextControl(
  control: Partial<GeminiControlDoc> | undefined,
  usage: Partial<GeminiUsageDoc> | undefined,
  req: GeminiControlRequest,
  month: string,
  at: string,
): GeminiControlDoc {
  const current = controlWithDefaults(control);
  if (req.action === 'budget') {
    if (!isAmount(req.budgetChf)) throw new ControlError('amount');
    // applies at once: a limit raised for this month would otherwise keep the old ceiling
    return { ...current, budgetChf: req.budgetChf, raisedLimitChf: 0, raisedMonth: '' };
  }
  if (req.action === 'block') {
    return current.manualBlock ? current : { ...current, manualBlock: true, blockedAt: at };
  }

  const limit = geminiLimitChf(current, month);
  const costChf = usdToChf(usage?.costUsd ?? 0, current);
  const limitReached = geminiLimitReached(costChf, limit);
  const cleared = { ...current, manualBlock: false, blockedAt: '' };
  if (!limitReached) return cleared;
  if (req.limitChf === undefined) throw new ControlError('limit-needed');
  if (!isAmount(req.limitChf) || req.limitChf <= costChf) throw new ControlError('amount');
  return { ...cleared, raisedLimitChf: req.limitChf, raisedMonth: month };
}

export interface ControlActivity {
  action: 'gemini-budget' | 'gemini-block' | 'gemini-unblock' | 'gemini-auto-block' | 'gemini-warning' | 'gemini-refused';
  payload: Record<string, number | string>;
}

export interface ControlPlan {
  control: GeminiControlDoc;
  /** The warnings the new limit crosses; a lowered budget can cross one without any call. */
  claimed: GeminiWarning[];
  /** Absent when nothing changed: no second activity row. */
  activity?: ControlActivity;
}

export function planControl(
  control: Partial<GeminiControlDoc> | undefined,
  usage: GeminiUsageDoc | undefined,
  req: GeminiControlRequest,
  month: string,
  at: string,
): ControlPlan {
  const next = nextControl(control, usage, req, month, at);
  const changed = JSON.stringify(next) !== JSON.stringify(controlWithDefaults(control));
  const claimed = usage ? warningsToClaim(usage, next, at) : [];
  if (!changed) return { control: next, claimed };
  const was = controlWithDefaults(control);
  const raiseApplied = next.raisedLimitChf !== was.raisedLimitChf || next.raisedMonth !== was.raisedMonth;
  const activity: ControlActivity =
    req.action === 'budget'
      ? { action: 'gemini-budget', payload: { budgetChf: req.budgetChf } }
      : req.action === 'block'
        ? { action: 'gemini-block', payload: {} }
        : { action: 'gemini-unblock', payload: raiseApplied ? { limitChf: next.raisedLimitChf } : {} };
  return { control: next, claimed, activity };
}

/** The `activities` row of a budget change (scope aoc), without `createdAt`, which the writer sets on the server. */
export function activityRow(
  activity: Pick<ControlActivity, 'action' | 'payload'>,
  author: AvatarInfo,
  at: string,
): Record<string, unknown> {
  return {
    tenants: [OPERATOR_TENANT_ID],
    isArchived: false,
    timestamp: at,
    scope: 'aoc',
    action: activity.action,
    roleNeeded: 'admin',
    payload: JSON.stringify(activity.payload),
    author,
    index: `t:${at} c:aoc a:${activity.action}`,
  };
}
