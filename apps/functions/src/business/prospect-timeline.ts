// apps/functions/src/business/prospect-timeline.ts
import type { Firestore } from 'firebase-admin/firestore';
import { toStoreDateTime } from '../srv/zurich-time';

/**
 * Spec 1.192 §5.2 — a system entry on a prospect's CRM timeline. A `CommentModel`-shaped document
 * on `parentKey = 'prospect.<key>'`; the Admin SDK writes it, rules keep prospect comments admin-only.
 * `now` is a parameter so the shape is testable; `tags` is the activity type (`system`, or `mail` for a sent Versand).
 */
export function systemComment(tenantId: string, prospectKey: string, text: string, now: string, tags = 'system'): Record<string, unknown> {
  const parentKey = `prospect.${prospectKey}`;
  return {
    parentKey,
    isArchived: false,
    tenants: [tenantId],
    description: text,
    authorKey: '',
    authorName: 'System',
    creationDateTime: now,
    tags,
    attachmentKeys: [],
    index: `ak:system, d:${now}, pk:${parentKey}`,
  };
}

export async function addSystemComment(db: Firestore, tenantId: string, prospectKey: string, text: string): Promise<void> {
  await db.collection('comments').add(systemComment(tenantId, prospectKey, text, toStoreDateTime(new Date())));
}
