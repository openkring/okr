import { Injectable, PLATFORM_ID, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { FieldPath, doc } from 'firebase/firestore';
import { fromRef } from 'rxfire/firestore';
import { EMPTY, Observable, catchError, map } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import {
  KringDogActionCollection, KringDogActionDoc, KringDogHandCollection, KringDogHandDoc, KringDogSeat,
  KringDogTableCollection, KringDogTableMode, KringDogTableModel, KringDogTableStatus,
} from '@okr/shared-models';
import { Card, INVITE_TTL_MS, actionAnswered, KringDogAction, KringDogPublicState, TABLE_NAME_MAX, TABLE_TTL_MS } from '@okr/games-kringdog-util';

/** A person at the table: personKey and display name. */
export interface KringDogTablePerson {
  personKey: string;
  name: string;
}

/** Who writes: the host's writes push the table's TTL on, a guest's must not touch `expiresAt` (firestore.rules). */
export type KringDogWriter = 'host' | 'guest';

/** A guest's pending move as written to `actions/{guestPersonKey}`. */
export interface KringDogPendingAction {
  id: string;
  action: KringDogAction;
}

const nowIso = (): string => new Date().toISOString();
const inMs = (ms: number): Date => new Date(Date.now() + ms);
/** Plain JSON data for Firestore: drops `undefined`, which Firestore refuses. */
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * Firestore access of a live KringDog table (spec 1.227 «Live play»): `kringdog-tables/{id}`, a guest's hand in
 * `hands/{guestPersonKey}` and a guest's pending move in `actions/{guestPersonKey}`. Thin on purpose: who may write
 * what is decided by firestore.rules, what to write by `KringDogStore`.
 *
 * TTL (`expiresAt`), as the rules require:
 * - the table, the hands and the actions are created with a batch `set` that already carries `expiresAt` as a
 *   `Date` (stored as a Timestamp); `createObject` would serialise it to a string and the rules deny it;
 * - every host write to the table (`publish`, `setStatus(…, 'host')`, `beat(…, 'host')`) pushes it to
 *   now + TABLE_TTL_MS; guest writes never write it;
 * - the hands are written once per deal, so the host keeps them alive with `touchHands` from its heartbeat
 *   (Task 13), or a slow round would lose them to the TTL.
 */
@Injectable({ providedIn: 'root' })
export class KringDogTableService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));

  private handsPath(tableId: string): string {
    return `${KringDogTableCollection}/${tableId}/${KringDogHandCollection}`;
  }

  private actionsPath(tableId: string): string {
    return `${KringDogTableCollection}/${tableId}/${KringDogActionCollection}`;
  }

  /** Runs one batch; false when it failed (logged, no toast: the caller decides what the user sees). */
  private async batch(context: string, build: Parameters<FirestoreService['commitBatch']>[1]): Promise<boolean> {
    try {
      await this.firestoreService.commitBatch(context, build);
      return true;
    } catch (e) {
      console.error(`KringDogTableService.${context}`, e);
      return false;
    }
  }

  /**
   * Updates only `pairs` of the table (a string path is split on dots, a `FieldPath` never), through `batch`: false
   * when it failed, logged and without the error toast of `FirestoreService.updateFieldPaths`.
   */
  private updateTable(context: string, tableId: string, pairs: ReadonlyArray<readonly [string | FieldPath, unknown]>): Promise<boolean> {
    const [[field, value], ...rest] = pairs;
    return this.batch(context, b => {
      b.update(doc(this.firestoreService.firestore, KringDogTableCollection, tableId), field, value, ...rest.flat());
    });
  }

  /**
   * Host: creates the invitation in one write. `seats` are the four seats as the setup placed them (seat 0 = host,
   * the guest seats hold exactly `guests`); names are cut to the rules' bound. `guestPersonKeys` is taken from the
   * guest seats, and a mismatch with `guests` is refused before it reaches the rules. A guest seat starts without
   * `accepted`: absent = not answered yet, `true` = yes, `false` = no (ruling R12). Resolves the table id, or
   * undefined when the seats disagree with `guests` or the write failed.
   */
  public async invite(
    tenantId: string, host: KringDogTablePerson, mode: KringDogTableMode, guests: KringDogTablePerson[], seats: KringDogSeat[],
  ): Promise<string | undefined> {
    const guestPersonKeys = seats.filter(s => s.kind === 'guest').map(s => s.personKey ?? '');
    const wanted = guests.map(g => g.personKey);
    if (guestPersonKeys.length !== wanted.length || !wanted.every(k => guestPersonKeys.includes(k))) {
      console.error('KringDogTableService.invite: the guest seats do not match the guests', { guestPersonKeys, wanted });
      return undefined;
    }
    const id = globalThis.crypto.randomUUID();
    const now = nowIso();
    const heartbeat: Record<string, number> = { [host.personKey]: 0 };
    for (const k of guestPersonKeys) heartbeat[k] = 0;
    const table: Omit<KringDogTableModel, 'okey'> = {
      tenants: [tenantId],
      hostPersonKey: host.personKey,
      hostName: host.name.slice(0, TABLE_NAME_MAX),
      mode,
      seats: plain(seats.map(({ accepted: _unanswered, ...s }) =>
        (s.name === undefined ? s : { ...s, name: s.name.slice(0, TABLE_NAME_MAX) }))),
      guestPersonKeys,
      status: 'invited',
      state: null,
      replaced: [],
      heartbeat,
      createdAt: now,
      updatedAt: now,
      expiresAt: inMs(INVITE_TTL_MS),
    };
    const ok = await this.batch('invite', b => {
      b.set(doc(this.firestoreService.firestore, KringDogTableCollection, id), table);
    });
    return ok ? id : undefined;
  }

  /**
   * Host, while the table is `invited`: puts another person on a guest seat after a «no» or no answer (ruling R12).
   * Writes the seats (each guest keeps its answer, the new one has none) and `guestPersonKeys` taken from them, and
   * starts the invitation afresh: `createdAt` now and the TTL of an invitation. The heartbeat map is left alone (a
   * host write may only change its own entry); the new guest's first beat adds its entry.
   */
  public async reinvite(tableId: string, seats: KringDogSeat[]): Promise<boolean> {
    const now = nowIso();
    return this.updateTable('reinvite', tableId, [
      ['seats', plain(seats.map(s => (s.name === undefined ? s : { ...s, name: s.name.slice(0, TABLE_NAME_MAX) })))],
      ['guestPersonKeys', seats.filter(s => s.kind === 'guest').map(s => s.personKey ?? '')],
      ['createdAt', now],
      ['updatedAt', now],
      ['expiresAt', inMs(INVITE_TTL_MS)],
    ]);
  }

  /** The table, live; undefined once it is deleted or unreadable. */
  public table$(tableId: string): Observable<KringDogTableModel | undefined> {
    return this.firestoreService.readObject<KringDogTableModel>(KringDogTableCollection, tableId).pipe(
      map(t => (t ? { ...t, okey: tableId } : undefined)),
    );
  }

  /**
   * A freshness signal only: true for each server-confirmed snapshot of the table (not from the cache, no pending
   * writes of this device). Listens with metadata changes, so the server's acknowledgement of a heartbeat counts.
   * Table data and «gone» detection stay with `table$` (FirestoreService, with its App Check recovery): an error
   * here completes the stream without a value, and the caller subscribes again later.
   */
  public serverConfirmed$(tableId: string): Observable<boolean> {
    if (!this.browser || !tableId) return EMPTY;
    const ref = doc(this.firestoreService.firestore, KringDogTableCollection, tableId);
    return fromRef(ref, { includeMetadataChanges: true }).pipe(
      map(snap => snap.exists() && !snap.metadata.fromCache && !snap.metadata.hasPendingWrites),
      catchError(e => {
        console.warn('KringDogTableService.serverConfirmed$', e);
        return EMPTY;
      }),
    );
  }

  /** Guest: its own hand as dealt, live; only that guest may read it. */
  public hand$(tableId: string, personKey: string): Observable<KringDogHandDoc | undefined> {
    return this.firestoreService.readObject<KringDogHandDoc>(this.handsPath(tableId), personKey);
  }

  /** Open invitations for `personKey` in `tenantId` (the query the composite index and the rules expect). */
  public invitesFor$(tenantId: string, personKey: string): Observable<KringDogTableModel[]> {
    return this.firestoreService.searchData<KringDogTableModel>(KringDogTableCollection, [
      { key: 'tenants', operator: '==', value: [tenantId] },
      { key: 'guestPersonKeys', operator: 'array-contains', value: personKey },
      { key: 'status', operator: '==', value: 'invited' },
    ], 'none');
  }

  /**
   * Host: the new public state, plus `extra` fields (e.g. `status`, `replaced`), both as plain JSON data (no `Date`,
   * no `undefined`); pushes the TTL on.
   */
  public async publish(tableId: string, pub: KringDogPublicState, extra: Record<string, unknown> = {}): Promise<boolean> {
    return this.updateTable('publish', tableId, [
      ['state', plain(pub)],
      ['updatedAt', nowIso()],
      ['expiresAt', inMs(TABLE_TTL_MS)],
      ...Object.entries(plain(extra)),
    ]);
  }

  /** Host: a guest's cards of round `round`. False when the write failed or the guest key is empty. */
  public async writeHand(tableId: string, personKey: string, cards: Card[], round: number): Promise<boolean> {
    if (!personKey) return false;
    const hand: KringDogHandDoc = {
      cards: cards.map(c => ({ id: c.id, rank: c.rank, suit: c.suit })),
      round,
      expiresAt: inMs(TABLE_TTL_MS),
    };
    return this.batch('writeHand', b => {
      b.set(doc(this.firestoreService.firestore, this.handsPath(tableId), personKey), hand);
    });
  }

  /**
   * Host: pushes the TTL of the guests' hands on. Call it from the host heartbeat (e.g. with `handTtlDue`-like
   * spacing): a hand is written once per deal and would otherwise expire in a slow round. Only hands that were
   * written may be passed (an update of a missing document fails the whole batch).
   */
  public async touchHands(tableId: string, personKeys: readonly string[]): Promise<boolean> {
    const keys = personKeys.filter(k => !!k);
    if (keys.length === 0) return true;
    const expiresAt = inMs(TABLE_TTL_MS);
    return this.batch('touchHands', b => {
      for (const k of keys) b.update(doc(this.firestoreService.firestore, this.handsPath(tableId), k), { expiresAt });
    });
  }

  /** Guest: its move for the host to apply, in `actions/{personKey}`; false when the write failed. */
  public async submit(tableId: string, personKey: string, pending: KringDogPendingAction): Promise<boolean> {
    if (!personKey) return false;
    const data: KringDogActionDoc = {
      id: pending.id,
      action: plain(pending.action) as unknown as Record<string, unknown>,
      expiresAt: inMs(TABLE_TTL_MS),
    };
    return this.batch('submit', b => {
      b.set(doc(this.firestoreService.firestore, this.actionsPath(tableId), personKey), data);
    });
  }

  /** A guest's pending move, live, for the host (and that guest: gone = answered); undefined while there is none. */
  public readAction$(tableId: string, personKey: string): Observable<KringDogPendingAction | undefined> {
    return this.firestoreService.readObject<KringDogActionDoc>(this.actionsPath(tableId), personKey).pipe(
      map(a => (a ? { id: a.id, action: a.action as unknown as KringDogAction } : undefined)),
    );
  }

  /**
   * Host: removes a guest's pending move once applied (or refused), but only while it is still move `id`
   * (`actionAnswered`): a move the guest sent meanwhile stays. Read and delete in one transaction.
   */
  public async clearAction(tableId: string, personKey: string, id: string): Promise<void> {
    if (!personKey) return;
    const ref = doc(this.firestoreService.firestore, this.actionsPath(tableId), personKey);
    try {
      await this.firestoreService.runTransactionWithRetry('clearAction', async tx => {
        const snap = await tx.get(ref);
        if (actionAnswered(snap.data() as { id: string } | undefined, id)) tx.delete(ref);
      });
    } catch (e) {
      console.error('KringDogTableService.clearAction', e);
    }
  }

  /**
   * Either side: bumps its own heartbeat entry. The host's beat also pushes the table's TTL on (a host write);
   * a guest's beat writes nothing else.
   */
  public async beat(tableId: string, personKey: string, n: number, writer: KringDogWriter): Promise<void> {
    if (!personKey) return;
    await this.updateTable('beat', tableId, [
      [new FieldPath('heartbeat', personKey), n],
      ...(writer === 'host' ? [['expiresAt', inMs(TABLE_TTL_MS)] as const] : []),
    ]);
  }

  /**
   * Guest: its answer to the invitation, as `accepted` on its own seat, and nothing else (ruling R12): after a «no»
   * the table stays `invited`, so the host can invite someone else for that seat or cancel. Read-modify-write in a
   * transaction, as the rules compare the whole seat list.
   */
  public async answer(tableId: string, personKey: string, accepted: boolean): Promise<boolean> {
    if (!personKey) return false;
    const ref = doc(this.firestoreService.firestore, KringDogTableCollection, tableId);
    try {
      await this.firestoreService.runTransactionWithRetry('answer', async tx => {
        const snap = await tx.get(ref);
        const t = snap.data() as KringDogTableModel | undefined;
        if (!t || t.status !== 'invited') throw new Error('not an open invitation');
        const seats = t.seats.map(s => (s.kind === 'guest' && s.personKey === personKey ? { ...s, accepted } : s));
        tx.update(ref, { seats, updatedAt: nowIso() });
      });
      return true;
    } catch (e) {
      console.error('KringDogTableService.answer', e);
      return false;
    }
  }

  /**
   * The table's status. The host also writes `extra` (plain JSON data) and pushes the TTL on; a guest may only
   * move `playing` → `aborted` (after losing the host), and its `extra` is ignored.
   */
  public async setStatus(
    tableId: string, status: KringDogTableStatus, writer: KringDogWriter, extra: Record<string, unknown> = {},
  ): Promise<boolean> {
    return this.updateTable('setStatus', tableId, [
      ['status', status],
      ['updatedAt', nowIso()],
      ...(writer === 'host' ? [['expiresAt', inMs(TABLE_TTL_MS)] as const, ...Object.entries(plain(extra))] : []),
    ]);
  }

  /**
   * Host: deletes the guests' hands and actions, then the table, in one batch (the sub-collection rules read the
   * table as it was before the batch). Deleting a missing hand or action is a no-op.
   */
  public async remove(tableId: string, guestPersonKeys: readonly string[]): Promise<boolean> {
    const fs = this.firestoreService.firestore;
    return this.batch('remove', b => {
      for (const k of guestPersonKeys.filter(g => !!g)) {
        b.delete(doc(fs, this.handsPath(tableId), k));
        b.delete(doc(fs, this.actionsPath(tableId), k));
      }
      b.delete(doc(fs, KringDogTableCollection, tableId));
    });
  }
}
