// apps/functions/src/task/open-task-count.ts
//
// The task part of the server badge ledger (spec 1.127 §3.7 B1): the number of open tasks the app counts
// for the person in this tenant (`openTaskCountFilters`).

import { getFirestore } from 'firebase-admin/firestore';

import { openTaskCountFilters } from './task-decisions';

const TASK_COLLECTION = 'tasks';

/** How many open tasks `assigneeKey` has in `tenantId`. */
export async function countOpenTasks(tenantId: string, assigneeKey: string): Promise<number> {
  let query: FirebaseFirestore.Query = getFirestore().collection(TASK_COLLECTION);
  for (const [field, op, value] of openTaskCountFilters(tenantId, assigneeKey)) {
    query = query.where(field, op, value);
  }
  return (await query.count().get()).data().count;
}
