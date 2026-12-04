// Keeps the Infomaniak mail redirection of a responsibility's role address in line when the responsibility changes
// (spec 1.186). Only alias-relevant fields start a sync; the nightly sweep catches whatever this misses.
// Runs as the `mailAlias` handler of the `onResponsibilityDocWritten` trigger (responsibility/on-responsibility-doc-written.ts).
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { AppConfigCollection, MailAliasCollection, ResponsibilityModel, mailAliasDocId } from '@okr/shared-models';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import { stepCompleted, syncPlan } from './alias-scope';
import { firestoreAliasStore, syncResponsibilityAlias } from './alias-sync';
import { firestoreTargetReader } from './alias-targets';
import type { ResponsibilityWrittenEvent } from '../responsibility/responsibility-written-event';
import { createInfomaniakClient, describeError, infomaniakApiToken } from './infomaniak-client';

/** true when `after` differs from `before` in a field the alias depends on, or a managed responsibility was deleted. */
export function aliasRelevantChange(before?: ResponsibilityModel, after?: ResponsibilityModel): boolean {
  if (!after) return !!before?.hasManagedAlias;
  if (!before) return after.hasManagedAlias === true;
  return before.email !== after.email
    || before.hasManagedAlias !== after.hasManagedAlias
    || before.responsibleAvatar?.key !== after.responsibleAvatar?.key
    || before.delegateAvatar?.key !== after.delegateAvatar?.key
    || before.delegateValidFrom !== after.delegateValidFrom
    || before.delegateValidTo !== after.delegateValidTo
    || before.validFrom !== after.validFrom
    || before.validTo !== after.validTo
    || before.isArchived !== after.isArchived
    || [...before.tenants].sort().join(',') !== [...after.tenants].sort().join(',');
}

const toModel = (id: string, data: Record<string, unknown> | undefined): ResponsibilityModel | undefined =>
  data ? Object.assign(new ResponsibilityModel(''), data, { okey: id }) : undefined;

/** The `mailAlias` handler; needs the `infomaniakApiToken` secret on the trigger. */
export async function handleMailAlias(event: ResponsibilityWrittenEvent): Promise<void> {
  const id = event.params['id'];
  const before = toModel(id, event.data?.before.data());
  const after = toModel(id, event.data?.after.data());
  if (!aliasRelevantChange(before, after)) return;

  // a deleted responsibility is synced as an archived one, which removes its redirection
  const r = after ?? Object.assign(before as ResponsibilityModel, { isArchived: true });
  try {
    const db = getFirestore();
    const row = (await db.collection(MailAliasCollection).doc(mailAliasDocId(`responsibility.${r.okey}`)).get()).data();
    const steps = syncPlan(r, row ? { tenants: (row['tenants'] ?? []) as string[] } : undefined);
    for (const [i, step] of steps.entries()) {
      const config = step.mailTenant ? ((await db.collection(AppConfigCollection).doc(step.mailTenant).get()).data() ?? {}) : {};
      const written = await syncResponsibilityAlias({
        client: createInfomaniakClient(infomaniakApiToken.value()),
        reader: firestoreTargetReader(db),
        store: firestoreAliasStore(db),
        mailHostingId: String(config['mailHostingId'] ?? ''),
        emailDomain: String(config['emailDomain'] ?? ''),
        today: getTodayStr(DateFormat.StoreDate),
        now: new Date().toISOString(),
      }, step.responsibility);
      if (i < steps.length - 1 && !stepCompleted(written)) {
        logger.warn(`onResponsibilityDocWritten: the old alias of responsibility ${id} could not be removed yet, its new alias waits`);
        break;
      }
    }
  } catch (e) {
    // no retry: the nightly sweep revisits managed responsibilities and every alias row that is not disabled
    logger.error(`onResponsibilityDocWritten: sync of responsibility ${id} failed`, { error: describeError(e) });
  }
}
