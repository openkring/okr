import { GeminiControlCollection, GeminiControlDoc, GeminiControlKey, GeminiUsageCollection, GeminiUsageDoc } from '@okr/shared-models';
import { DateFormat } from '@okr/shared-util-core';
import { getFirestore } from 'firebase-admin/firestore';
import { UsageChange, applyUsage, utcStamp, warningsToClaim } from './usage.util';

export interface GeminiStore {
  /** Throws when the documents cannot be read. */
  read(month: string): Promise<{ control?: GeminiControlDoc; usage?: GeminiUsageDoc }>;
  /** One transaction: adds the change and claims the warnings it crosses. */
  record(month: string, change: UsageChange): Promise<void>;
}

export const firestoreGeminiStore: GeminiStore = {
  async read(month) {
    const db = getFirestore();
    const [control, usage] = await Promise.all([
      db.collection(GeminiControlCollection).doc(GeminiControlKey).get(),
      db.collection(GeminiUsageCollection).doc(month).get(),
    ]);
    return { control: control.data() as GeminiControlDoc | undefined, usage: usage.data() as GeminiUsageDoc | undefined };
  },

  async record(month, change) {
    const db = getFirestore();
    const controlRef = db.collection(GeminiControlCollection).doc(GeminiControlKey);
    const usageRef = db.collection(GeminiUsageCollection).doc(month);
    await db.runTransaction(async (tx) => {
      const [control, usage] = await Promise.all([tx.get(controlRef), tx.get(usageRef)]);
      const next = applyUsage(usage.data() as GeminiUsageDoc | undefined, month, change);
      next.warnings = [...next.warnings, ...warningsToClaim(next, control.data() as GeminiControlDoc | undefined, utcStamp(Date.now(), DateFormat.StoreDateTime))];
      tx.set(usageRef, next);
    });
  },
};
