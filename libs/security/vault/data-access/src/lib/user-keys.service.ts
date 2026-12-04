import { inject, Injectable } from '@angular/core';
import { doc, FieldPath, serverTimestamp } from 'firebase/firestore';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { AukWrap, UserKeysCollection, UserKeysModel } from '@okr/shared-models';

/** A JSON copy: drops `undefined` members, which Firestore refuses. */
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * userKeys/{personKey}: public keys, the sealed keyset and the AUK wraps (spec 1.196 §5.2).
 * Holds no secret: the keyset is ciphertext. Writes reject on failure (no toast) — the caller
 * shows its own message.
 */
@Injectable({ providedIn: 'root' })
export class UserKeysService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly env = inject(ENV);

  /** The person's own keys, read from the server when online; undefined when there are none yet. */
  public async mine(personKey: string): Promise<UserKeysModel | undefined> {
    if (!personKey) return undefined;
    return this.firestoreService.readModelOnce<UserKeysModel>(UserKeysCollection, personKey);
  }

  /** Other people's keys (public parts are what callers use), keyed by personKey; missing persons are left out. */
  public async of(personKeys: string[]): Promise<Record<string, UserKeysModel>> {
    const unique = [...new Set(personKeys.filter((k) => !!k))];
    const read = await Promise.all(unique.map((k) => this.firestoreService.readModelOnce<UserKeysModel>(UserKeysCollection, k)));
    const out: Record<string, UserKeysModel> = {};
    read.forEach((m, i) => {
      if (m) out[unique[i]] = m;
    });
    return out;
  }

  /**
   * Creates (or, after lost keys, replaces) the person's keys. `createdAt` is the server time
   * (rule `createdAt == request.time`, ruling R14); `keysReplacedAt` is left to the Cloud Function.
   */
  public async create(k: UserKeysModel): Promise<void> {
    const personKey = k.okey;
    if (!personKey) throw new Error('UserKeysService.create: okey (= personKey) is mandatory');
    const data = {
      tenants: [this.env.tenantId],
      isArchived: false,
      identityPublicKey: k.identityPublicKey,
      signingPublicKey: k.signingPublicKey,
      keyset: k.keyset,
      aukWraps: plain(k.aukWraps),
      createdAt: serverTimestamp(),
    };
    await this.firestoreService.commitBatch(`UserKeysService.create(${personKey})`, (batch) => {
      batch.set(doc(this.firestoreService.firestore, `${UserKeysCollection}/${personKey}`), data);
    });
  }

  /** Adds or replaces one AUK wrap (`password`, `recovery`, `passkey:{credentialId}`); the id may contain dots. */
  public async addWrap(personKey: string, id: string, w: AukWrap): Promise<void> {
    await this.firestoreService.commitBatch(`UserKeysService.addWrap(${personKey})`, (batch) => {
      batch.update(doc(this.firestoreService.firestore, `${UserKeysCollection}/${personKey}`), new FieldPath('aukWraps', id), plain(w));
    });
  }
}
