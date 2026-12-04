// The `prospects.*` branch of `submitForm` (C5 §2, 1.192 phase 2): the prospect, plus — on the visitor's
// request — a newsletter sign-up that carries the new prospect's key through the double opt-in.

import { logger } from 'firebase-functions/v2';
import type { Firestore } from 'firebase-admin/firestore';

import { createProspect } from '../business/prospect';
import { splitContactName } from '../marketing/invite';
import { checkNewsletterGroup, createNewsletterSignup } from '../newsletter/signup';

export interface ProspectFormInput {
  isSpam: boolean;
  tenantId: string;
  formKey: string;
  /** the submitted values; `newsletter` is the checkbox, `groupKey` the section's implicit value */
  values: Record<string, unknown>;
  /** the mapping's defaults, applied over the submitted values */
  defaults?: Record<string, unknown>;
  now: Date;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Creates the prospect and returns its key. A spam-flagged lead is NOT stored (it would go straight into the
 * partner pool) and gets a random id. When the checkbox `newsletter` is ticked and the section supplied a
 * live newsletter `groupKey` of this tenant, one signup is created through `createNewsletterSignup` (the
 * mailbox limits apply when its confirmation mail goes out). A missing, archived or foreign group is not an
 * error: the prospect stands, no signup is stored — the lead must not be lost over the newsletter. The same
 * holds when the signup itself is refused (malformed e-mail).
 */
export async function submitProspectForm(db: Firestore, input: ProspectFormInput): Promise<string> {
  if (input.isSpam) return crypto.randomUUID();
  const { values } = input;
  const prospectKey = await createProspect({ ...values, ...(input.defaults ?? {}) });

  const wantsNewsletter = values['newsletter'] === true || values['newsletter'] === 'true';
  const groupKey = text(values['groupKey']);
  if (!wantsNewsletter) return prospectKey;
  if (groupKey === '' || !(await checkNewsletterGroup(db, input.tenantId, groupKey)).ok) {
    logger.warn(`prospect form ${input.formKey}: newsletter ticked but no usable group — prospect ${prospectKey} stored without signup`);
    return prospectKey;
  }
  const { firstName, lastName } = splitContactName(text(values['contactName']) || text(values['name']));
  try {
    await createNewsletterSignup(db, {
      tenantId: input.tenantId,
      formKey: input.formKey,
      now: input.now,
      prospectKey,
      values: { groupKey, email: values['email'], firstName, lastName, city: '' },
    });
  } catch (e) {
    // e.g. a malformed address: the prospect is already stored, so failing here would make a retry duplicate it
    logger.warn(`prospect form ${input.formKey}: newsletter signup refused for prospect ${prospectKey} — ${e instanceof Error ? e.message : 'unknown'}`);
  }
  return prospectKey;
}
