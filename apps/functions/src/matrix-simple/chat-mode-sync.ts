// apps/functions/src/matrix-simple/chat-mode-sync.ts
//
// Eine geschlossene Gruppe (`chatMode: 'members'`) heisst: der Raum spiegelt die Mitgliederliste.
// `requestGroupRoomAccess` setzt das aber nur an der TUER durch — wer schon im Raum sitzt, bleibt.
// Und es gibt zwei Wege hinein, die die Tuer nie sieht:
//
//   - die Gruppe war 'shared' (Standard), jemand hat den Chat geoeffnet und wurde zwangsweise
//     beigetreten; danach wurde sie auf 'members' umgestellt;
//   - ein Gruppen-Admin wird zugelassen (Ausnahme in `requestGroupRoomAccess`) und spaeter aus
//     `admins[]` entfernt.
//
// In beiden Faellen sagt die Gruppenansicht korrekt «nur fuer Mitglieder», Synapse schickt aber
// weiter Pushes, und das Dashboard (Nachrichten-Sektion) zeigt ungelesene Nachrichten eines
// Raums, den die Person ueber die Gruppe gar nicht oeffnen darf. So gefunden 2026-10-05 in
// «4x Mittwoch», «Ruderkurs August» und «Gipfelischiff».
//
// Dieser Trigger raeumt den Raum genau dann auf, wenn sich an der Zulassung etwas aendert:
// beim Wechsel auf 'members' und bei einer Aenderung von `admins[]` einer 'members'-Gruppe.
// Fuer 'shared'/'ask' tut er sonst nichts — dort sind Nicht-Mitglieder gewollt (Kursteilnehmende).
//
// Ausnahme (2.174): die Support-Gruppe `<tenant>_support` ist immer 'ask' — jede Person bekommt einen
// eigenen Raum mit dem Team. Wechselt eine aeltere Support-Gruppe von 'shared' auf 'ask', sitzen im
// Gruppenraum noch alle, die ihn frueher geoeffnet haben, und lesen jede Anfrage mit. Dann wird der
// Raum wie bei 'members' auf Mitglieder (das Team), Gruppen-Admins und Dienstkonten reduziert.

import { hiddenGroupKey } from '@okr/shared-util-core';

import type { GroupWrittenEvent } from '../group/group-written-event';

import {
  matrixAdminToken,
  serverHostname,
  ensureAdminInRoom,
  kickUserFromRoom,
  activeGroupMemberKeys,
  resolveGroupRoom,
} from './shared';
import { readRoomMemberState, SERVICE_ACCOUNT_LOCALPARTS } from './membership-sync';

interface GroupChatModeDoc {
  chatMode?: string;
  tenants?: string[];
  matrixRoomId?: string;
  admins?: Array<{ key?: string }>;
}

/** Admin-Schluessel kleingeschrieben und sortiert — fuer den Vergleich vorher/nachher. */
export function adminKeysOf(doc: GroupChatModeDoc | undefined): string[] {
  return (doc?.admins ?? [])
    .map((a) => (a.key ?? '').toLowerCase())
    .filter((k) => k.length > 0)
    .sort();
}

/**
 * Muss der Raum einer Gruppe nach diesem Schreibvorgang aufgeraeumt werden?
 *
 * Nur bei einem UPDATE: eine neu angelegte Gruppe (auch ein Ad-hoc-Chat) hat noch keinen Raum
 * oder einen, den `createAdhocChat` gerade selbst befuellt — dort aufzuraeumen hiesse, mit dem
 * Anlegen um die Wette zu laufen.
 */
export function needsClosedRoomCleanup(
  before: GroupChatModeDoc | undefined,
  after: GroupChatModeDoc | undefined,
): boolean {
  if (!before || !after) return false;
  if (after.chatMode !== 'members') return false;
  if (!(after.matrixRoomId ?? '').trim()) return false;
  if (before.chatMode !== 'members') return true;
  return adminsChanged(before, after);
}

/** Hat sich `admins[]` geaendert (Reihenfolge und Gross-/Kleinschreibung zaehlen nicht)? */
export function adminsChanged(before: GroupChatModeDoc, after: GroupChatModeDoc): boolean {
  const had = adminKeysOf(before);
  const has = adminKeysOf(after);
  return had.length !== has.length || had.some((k, i) => k !== has[i]);
}

/** Ist `groupId` die reservierte Support-Gruppe eines ihrer Mandanten (`<tenant>_support`)? */
export function isSupportGroup(groupId: string, doc: GroupChatModeDoc | undefined): boolean {
  return (doc?.tenants ?? []).some((t) => hiddenGroupKey(t, 'support') === groupId);
}

/**
 * Muss der Raum der Support-Gruppe aufgeraeumt werden? Beim Wechsel einer bestehenden Gruppe auf 'ask'
 * (ein fehlendes `chatMode` gilt als 'shared') und, wie bei 'members', wenn sich `admins[]` einer
 * 'ask'-Support-Gruppe aendert. Ein leeres `matrixRoomId` beweist nicht, dass es keinen
 * Raum gibt (Alias, Name) — der Handler loest ihn darum selbst auf, ohne einen anzulegen.
 */
export function needsSupportAskCleanup(
  groupId: string,
  before: GroupChatModeDoc | undefined,
  after: GroupChatModeDoc | undefined,
): boolean {
  if (!before || !after) return false;
  if (!isSupportGroup(groupId, after)) return false;
  if (after.chatMode !== 'ask') return false;
  return before.chatMode !== 'ask' || adminsChanged(before, after);
}

/**
 * Wer sitzt im Raum einer geschlossenen Gruppe, ohne dort hinzugehoeren?
 * Zugelassen sind: aktive Mitglieder, Gruppen-Admins (wie in `requestGroupRoomAccess`) und
 * die Dienstkonten. Nur lokale Konten werden gemeldet — fremde Homeserver koennen wir nicht
 * kicken, und es gibt sie in Gruppenraeumen nicht.
 */
export function closedRoomIntruders(
  roomLocalparts: Iterable<string>,
  memberKeys: string[],
  adminKeys: string[],
): string[] {
  const allowed = new Set([...memberKeys, ...adminKeys].map((k) => k.toLowerCase()));
  return [...roomLocalparts]
    .map((lp) => lp.toLowerCase())
    .filter((lp) => !allowed.has(lp) && !SERVICE_ACCOUNT_LOCALPARTS.has(lp));
}

/**
 * Gruppendokument geschrieben → bei einer geschlossenen Gruppe Nicht-Mitglieder aus dem Raum
 * entfernen. Eigener Handler (`chatMode`) in `onGroupDocWritten`, neben `chatCleanup` und
 * `postPolicy`: `runHandlers` isoliert die Handler, ein Fehler im einen reisst die anderen
 * nicht mit.
 *
 * Fehler werden geloggt, nie geworfen. Was liegen bleibt, zeigt `auditGroupRoomMembers` und
 * entfernt `pruneGroupRoomExtras` (AOC).
 */
export async function handleGroupChatMode(event: GroupWrittenEvent): Promise<void> {
  const before = event.data?.before?.exists ? (event.data.before.data() as GroupChatModeDoc) : undefined;
  const after = event.data?.after?.exists ? (event.data.after.data() as GroupChatModeDoc) : undefined;
  const groupId = event.params.groupId;
  const supportToAsk = needsSupportAskCleanup(groupId, before, after);
  if (!supportToAsk && !needsClosedRoomCleanup(before, after)) return;

  try {
    const adminToken = matrixAdminToken.value();
    const hostname = serverHostname();
    const roomId = after!.matrixRoomId?.trim()
      || (supportToAsk ? await resolveGroupRoom(groupId, hostname, adminToken, { create: false }) : undefined);
    if (!roomId) return;
    const roomMembers = await readRoomMemberState(roomId, adminToken);
    const intruders = closedRoomIntruders(
      roomMembers.keys(),
      await activeGroupMemberKeys(groupId),
      adminKeysOf(after),
    );
    if (intruders.length === 0) return;

    await ensureAdminInRoom(roomId, adminToken);
    let kicked = 0;
    for (const localpart of intruders) {
      try {
        const reason = supportToAsk && before?.chatMode !== 'ask'
          ? 'Support-Anfragen laufen jetzt in eigenen Räumen'
          : 'Keine Mitgliedschaft in dieser Gruppe';
        if (await kickUserFromRoom(roomId, `@${localpart}:${hostname}`, adminToken, reason)) {
          kicked++;
        }
      } catch (error) {
        console.error(`onGroupChatModeWritten: failed to kick @${localpart} from ${roomId}:`, error);
      }
    }
    console.log(`onGroupChatModeWritten: ${groupId} ${supportToAsk ? 'support → ask' : 'closed'} → removed ${kicked}/${intruders.length} non-member(s) from room ${roomId}`);
  } catch (error) {
    console.error(`onGroupChatModeWritten: failed for group ${groupId}:`, error);
  }
}
