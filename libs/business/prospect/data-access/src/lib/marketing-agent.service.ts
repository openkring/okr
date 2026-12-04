import { Injectable } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { activeFirebaseApp } from '@okr/shared-config';

import {
  AgentEnrichment, AgentErrorKind, AgentFollowUp, AgentNewsletter, AgentSummary, FollowUpKind, NewsletterInviteState, agentErrorKind,
} from '@okr/business-prospect-util';

type AgentOp = 'summarize' | 'draftFollowUp' | 'enrichFromWebsite' | 'inviteToNewsletter' | 'draftNewsletter';

/**
 * A failed agent call. `kind` picks the plain message the ui shows (`agentErrorKind`); the server's
 * own message is kept for the console only.
 */
export class MarketingAgentError extends Error {
  constructor(
    public readonly kind: AgentErrorKind,
    public readonly code: string,
    message: string,
    /** the server's `details.reason`, e.g. 'blocked' or 'too-large' for an unreadable website */
    public readonly reason = '',
  ) {
    super(message);
    this.name = 'MarketingAgentError';
  }
}

/**
 * Client of the `marketingAgent` callable (spec 1.192 §6; `apps/functions/src/marketing`). Every op
 * returns a **draft** and the requests left this month — nothing is written until the user accepts.
 * Errors are rethrown as `MarketingAgentError`.
 */
@Injectable({ providedIn: 'root' })
export class MarketingAgentService {
  private readonly functions = getFunctions(activeFirebaseApp(), 'europe-west6');

  public summarize(prospectKey: string): Promise<AgentSummary> {
    return this.call<AgentSummary>('summarize', { prospectKey });
  }

  public draftFollowUp(prospectKey: string, kind: FollowUpKind, hint?: string): Promise<AgentFollowUp> {
    return this.call<AgentFollowUp>('draftFollowUp', hint ? { prospectKey, kind, hint } : { prospectKey, kind });
  }

  public enrichFromWebsite(prospectKey: string, url: string): Promise<AgentEnrichment> {
    return this.call<AgentEnrichment>('enrichFromWebsite', { prospectKey, url });
  }

  /**
   * Invites the prospect to a newsletter: the server stores a pending sign-up and mails the double-opt-in link.
   * No draft and no quota; the answer says what happened.
   */
  public inviteToNewsletter(prospectKey: string, groupKey: string): Promise<{ state: NewsletterInviteState }> {
    return this.call<{ state: NewsletterInviteState }>('inviteToNewsletter', { prospectKey, groupKey });
  }

  /**
   * Drafts one issue of a newsletter from the ticked articles of the tenant (at most 5) and/or a hint: subject and
   * article blocks for the Versand editor. Counts against the monthly quota; nothing is sent.
   */
  public draftNewsletter(groupKey: string, articleKeys: string[], hint: string): Promise<AgentNewsletter> {
    const trimmed = hint.trim();
    return this.call<AgentNewsletter>('draftNewsletter', trimmed ? { groupKey, articleKeys, hint: trimmed } : { groupKey, articleKeys });
  }

  private async call<Res>(op: AgentOp, data: Record<string, unknown>): Promise<Res> {
    const fn = httpsCallable<Record<string, unknown>, Res>(this.functions, 'marketingAgent');
    try {
      const result = await fn({ op, ...data });
      return result.data;
    } catch (error) {
      const e = error as { code?: unknown; message?: unknown; details?: unknown } | undefined;
      const code = typeof e?.code === 'string' ? e.code : '';
      const message = typeof e?.message === 'string' ? e.message : String(error);
      const details = e?.details as { reason?: unknown } | undefined;
      const reason = typeof details?.reason === 'string' ? details.reason : '';
      throw new MarketingAgentError(agentErrorKind(code, op, reason), code, message, reason);
    }
  }
}
