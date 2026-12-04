// apps/functions/src/marketing/index.ts
//
// marketingAgent — the marketing agent callable (spec 1.192 §6). One op router, five ops:
//  - summarize          { prospectKey }                         → { summary }
//  - draftFollowUp      { prospectKey, kind, hint? }            → { subject, body }   (body: <p> html)
//  - enrichFromWebsite  { prospectKey, url }                    → { fields, email?, phone? }
//  - inviteToNewsletter { prospectKey, groupKey }               → { state }   (stores a pending double-opt-in signup; no Gemini, no quota)
//  - draftNewsletter    { groupKey, hint?, articleKeys (≤ 5) }  → { subject, blocks: { title, html }[] }   (no prospect)
// Admins of the prospect's tenant (draftNewsletter: of their tenant) only; the four drafting ops write nothing to
// the prospect and send nothing.
import { defineSecret } from 'firebase-functions/params';
import { makeOpRouter } from '../_router';
import { makeMarketingOps, makeRealDeps } from './ops';

const geminiApiKey = defineSecret('GEMINI_API_KEY');

export const MARKETING_OPTIONS = {
  cors: true,
  region: 'europe-west6',
  enforceAppCheck: true,
  // sized for the heaviest op (website fetch + Gemini), spec §6.1: start here and measure
  memory: '512MiB' as const,
  timeoutSeconds: 120,
  secrets: [geminiApiKey],
};

export const marketingAgent = makeOpRouter('marketingAgent', MARKETING_OPTIONS, makeMarketingOps(makeRealDeps(() => geminiApiKey.value())));
