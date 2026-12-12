import { Injectable, inject } from '@angular/core';
import { FieldPath } from 'firebase/firestore';
import { Observable, map } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import {
  SchieberHandCollection, SchieberHandDoc, SchieberTableCollection, SchieberTableModel, SchieberTableStatus,
} from '@okr/shared-models';
import { Card, INVITE_TTL_MS, SchieberAction, SchieberPublicState, TABLE_NAME_MAX, TABLE_TTL_MS } from '@okr/games-schieber-util';

/** A person at the table: personKey and display name. */
export interface SchieberTablePerson {
  personKey: string;
  name: string;
}

const nowIso = (): string => new Date().toISOString();
const inMs = (ms: number): Date => new Date(Date.now() + ms);

/**
 * Firestore access of a live Schieber table (spec 1.215 «Mode 2»): `schieber-tables/{id}` and the guest's hand in
 * `schieber-tables/{id}/hands/{guestPersonKey}`. Thin on purpose: who may write what is decided by firestore.rules,
 * what to write by `SchieberStore`.
 *
 * `expiresAt` (the TTL field) is always written through `updateFieldPaths`, which keeps a `Date` a Firestore
 * Timestamp; `createObject` serialises through JSON and would store a string, which TTL ignores.
 */
@Injectable({ providedIn: 'root' })
export class SchieberTableService {
  private readonly firestoreService = inject(FirestoreService);

  private handsPath(tableId: string): string {
    return `${SchieberTableCollection}/${tableId}/${SchieberHandCollection}`;
  }

  /** Creates the invitation; resolves the table id, or undefined when the write failed (a toast says so). */
  public async invite(tenantId: string, host: SchieberTablePerson, guest: SchieberTablePerson): Promise<string | undefined> {
    const now = nowIso();
    const table: Omit<SchieberTableModel, 'okey' | 'expiresAt'> = {
      tenants: [tenantId],
      hostPersonKey: host.personKey,
      guestPersonKey: guest.personKey,
      hostName: host.name.slice(0, TABLE_NAME_MAX),
      guestName: guest.name.slice(0, TABLE_NAME_MAX),
      status: 'invited',
      state: null,
      pendingAction: null,
      heartbeat: { host: 0, guest: 0 },
      guestReplaced: false,
      createdAt: now,
      updatedAt: now,
    };
    const id = await this.firestoreService.createObject(SchieberTableCollection, globalThis.crypto.randomUUID(), table);
    if (id) await this.firestoreService.updateFieldPaths(SchieberTableCollection, id, [['expiresAt', inMs(INVITE_TTL_MS)]]);
    return id;
  }

  /** The table, live; undefined once it is deleted or unreadable. */
  public watch(tableId: string): Observable<SchieberTableModel | undefined> {
    return this.firestoreService.readObject<SchieberTableModel>(SchieberTableCollection, tableId).pipe(
      map(t => (t ? { ...t, okey: tableId } : undefined)),
    );
  }

  /** The guest's hand as dealt, live; only the guest may read it. */
  public watchHand(tableId: string, personKey: string): Observable<SchieberHandDoc | undefined> {
    return this.firestoreService.readObject<SchieberHandDoc>(this.handsPath(tableId), personKey);
  }

  /** Open invitations for `personKey` in `tenantId`. */
  public watchInvites(personKey: string, tenantId: string): Observable<SchieberTableModel[]> {
    return this.firestoreService.searchData<SchieberTableModel>(SchieberTableCollection, [
      { key: 'tenants', operator: 'array-contains', value: tenantId },
      { key: 'guestPersonKey', operator: '==', value: personKey },
      { key: 'status', operator: '==', value: 'invited' },
    ], 'none');
  }

  /** Host: the new public state, plus `extra` fields (e.g. `pendingAction: null`, `status`); pushes the TTL on. False when the write failed. */
  public async publish(tableId: string, state: SchieberPublicState, extra: Record<string, unknown> = {}): Promise<boolean> {
    return !!await this.firestoreService.updateFieldPaths(SchieberTableCollection, tableId, [
      ['state', JSON.parse(JSON.stringify(state))],
      ['updatedAt', nowIso()],
      ['expiresAt', inMs(TABLE_TTL_MS)],
      ...Object.entries(extra),
    ]);
  }

  /** Host: the guest's cards as dealt for hand `handNo`. False when the write failed or the guest is not known yet. */
  public async writeHand(tableId: string, guestKey: string, cards: Card[], handNo: number): Promise<boolean> {
    if (!guestKey) return false; // an empty key would make createObject pick a random document id
    const hand: SchieberHandDoc = { cards: cards.map(c => ({ suit: c.suit, rank: c.rank })), handNo };
    const ok = await this.firestoreService.createObject(this.handsPath(tableId), guestKey, hand);
    if (!ok) return false;
    await this.firestoreService.updateFieldPaths(this.handsPath(tableId), guestKey, [['expiresAt', inMs(TABLE_TTL_MS)]]);
    return true;
  }

  /** Host: pushes the TTL of the guest's hand on, for a hand played longer than the TTL. False when the write failed. */
  public async touchHand(tableId: string, guestKey: string): Promise<boolean> {
    if (!guestKey) return false;
    return !!await this.firestoreService.updateFieldPaths(this.handsPath(tableId), guestKey, [['expiresAt', inMs(TABLE_TTL_MS)]]);
  }

  /** Guest: a move for the host to apply; false when the write failed. */
  public async submit(tableId: string, action: SchieberAction): Promise<boolean> {
    return !!await this.firestoreService.updateFieldPaths(SchieberTableCollection, tableId, [
      ['pendingAction', { id: globalThis.crypto.randomUUID(), action: JSON.parse(JSON.stringify(action)) }],
      ['updatedAt', nowIso()],
    ]);
  }

  /** Either side: bumps its own heartbeat counter, and nothing else. */
  public async beat(tableId: string, role: 'host' | 'guest', n: number): Promise<void> {
    await this.firestoreService.updateFieldPaths(SchieberTableCollection, tableId, [[new FieldPath('heartbeat', role), n]]);
  }

  public async setStatus(tableId: string, status: SchieberTableStatus, extra: Record<string, unknown> = {}): Promise<void> {
    await this.firestoreService.updateFieldPaths(SchieberTableCollection, tableId, [
      ['status', status], ['updatedAt', nowIso()], ...Object.entries(extra),
    ]);
  }

  /** Host: deletes the guest's hand, then the table (the hand's rule reads the table). */
  public async remove(tableId: string, guestKey: string): Promise<void> {
    if (guestKey) await this.firestoreService.deleteObject(this.handsPath(tableId), guestKey);
    await this.firestoreService.deleteObject(SchieberTableCollection, tableId);
  }
}
