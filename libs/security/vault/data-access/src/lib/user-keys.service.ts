import { inject, Injectable } from '@angular/core';
import { doc, FieldPath, serverTimestamp } from 'firebase/firestore';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { isAutoLockMinutes } from '@okr/security-vault-util';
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

  /**
   * The person's own keys, a strict SERVER read: undefined = the server says there are none; a read
   * error (offline, cold cache, App Check denial) REJECTS — it must never look like «no keys», or the
   * UI would offer a setup that overwrites the real keys.
   */
  public async mine(personKey: string): Promise<UserKeysModel | undefined> {
    if (!personKey) return undefined;
    return this.readStrict(personKey);
  }

  /**
   * Other people's keys (callers use the public parts), keyed by personKey; persons without keys are
   * left out. Strict like {@link mine}: a read error rejects instead of dropping the person.
   */
  public async of(personKeys: string[]): Promise<Record<string, UserKeysModel>> {
    const unique = [...new Set(personKeys.filter((k) => !!k))];
    const read = await Promise.all(unique.map((k) => this.readStrict(k)));
    const out: Record<string, UserKeysModel> = {};
    read.forEach((m, i) => {
      if (m) out[unique[i]] = m;
    });
    return out;
  }

  private async readStrict(personKey: string): Promise<UserKeysModel | undefined> {
    const k = await this.firestoreService.readObjectStrict<UserKeysModel>(`${UserKeysCollection}/${personKey}`);
    return k ? { ...k, okey: personKey } : undefined;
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

  /** Sets the account's auto-lock time (1–60 minutes); a value outside that range is refused before writing. */
  public async setAutoLockMinutes(personKey: string, minutes: number): Promise<void> {
    if (!isAutoLockMinutes(minutes)) throw new Error(`UserKeysService.setAutoLockMinutes: ${minutes} is not a whole number of minutes from 1 to 60`);
    await this.firestoreService.commitBatch(`UserKeysService.setAutoLockMinutes(${personKey})`, (batch) => {
      batch.update(doc(this.firestoreService.firestore, `${UserKeysCollection}/${personKey}`), { autoLockMinutes: minutes });
    });
  }
}
