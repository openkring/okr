// pnpm exec esbuild scripts/migrate-tenant-key-groups.logic.test.ts --bundle --platform=node --packages=external \
//   --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/migrate-tenant-key-groups.logic.test.cjs
// node --test dist/scripts/migrate-tenant-key-groups.logic.test.cjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  planTenantKeyGroupMigration, relLogEntry, roomsNamedExactly,
  type MigrationInput, type Step,
} from './migrate-tenant-key-groups.logic';

const TODAY = '20261222';
const HOST = 'bkchat.etke.host';

const input = (tenantId: string, rest: Partial<MigrationInput> = {}): MigrationInput => ({
  tenantId, serverName: HOST, today: TODAY,
  orgGroup: { okey: tenantId, name: 'Ganzer Verein', matrixRoomId: '!room:' + HOST, hasChat: true, postPolicy: 'privileged', notifyType: 'memberOnly' },
  calendars: [], memberships: [], pages: [], sections: [], menuItems: [], albumSections: [],
  ...rest,
});

const kinds = (steps: Step[]) => steps.map(s => s.kind);
const ofKind = <K extends Step['kind']>(steps: Step[], kind: K) => steps.filter((s): s is Extract<Step, { kind: K }> => s.kind === kind);
const reports = (steps: Step[]) => ofKind(steps, 'report').map(r => r.text).join('\n');
const membership = (okey: string, memberKey: string, extra: object = {}) =>
  ({ okey, memberKey, dateOfExit: '', isArchived: false, ...extra });

const scs = () => input('scs', {
  calendars: [{ okey: 'scs', owner: 'org.scs' }],
  memberships: [membership('m1', 'p1')],
  pages: [{ okey: 'scs_content' }, { okey: 'scs_chat' }],
  sections: [{ okey: 'g-scs' }],
  menuItems: [{ okey: 'mi1', name: 'Ganzer Verein', url: '/private/group-view/scs' }, { okey: 'mi2', name: 'x', url: '/private/group-view/scs2' }],
  albumSections: [{ okey: 'album1', name: 'Album' }],
});
const elab = () => input('elab', {
  calendars: [{ okey: 'elab', owner: 'group.elab' }],
  memberships: ['a', 'b', 'c', 'd', 'e', 'f'].map(k => membership('m' + k, 'p' + k)),
});
const p13 = () => input('p13', { supportGroup: { okey: 'p13_support', name: 'Support' } });

test('scs: creates scs_all with the old room and postPolicy privileged, no calendar step, ends 1 membership', () => {
  const steps = planTenantKeyGroupMigration(scs());
  const [create] = ofKind(steps, 'createHiddenGroup');
  assert.equal(create.groupKey, 'scs_all');
  assert.equal(create.doc['name'], 'Ganzer Verein');
  assert.equal(create.doc['matrixRoomId'], '!room:' + HOST);
  assert.equal(create.doc['postPolicy'], 'privileged');
  assert.deepEqual(create.doc['tenants'], ['scs']);
  assert.equal(ofKind(steps, 'setCalendarOwner').length, 0);
  assert.deepEqual(ofKind(steps, 'endMembership').map(s => [s.membershipKey, s.dateOfExit]), [['m1', TODAY]]);
  assert.equal(ofKind(steps, 'endMembership')[0].relIsLast, true);
});

test('hidden group doc mirrors newHiddenGroup: chat only, registered, shared, tenant-scoped', () => {
  const { doc } = ofKind(planTenantKeyGroupMigration(scs()), 'createHiddenGroup')[0];
  assert.equal(doc['kind'], 'group');
  assert.equal(doc['visibility'], 'registered');
  assert.equal(doc['chatMode'], 'shared');
  assert.equal(doc['hasChat'], true);
  for (const f of ['hasContent', 'hasFiles', 'hasCalendar', 'hasTasks']) assert.equal(doc[f], false, f);
  assert.equal(doc['isArchived'], false);
  assert.equal('okey' in doc, false, 'okey is the document id, not a field');
});

test('scs: reports scs_content, scs_chat, sections/g-scs and the /group-view/scs menu row (not scs2)', () => {
  const text = reports(planTenantKeyGroupMigration(scs()));
  for (const needle of ['scs_content', 'scs_chat', 'sections/g-scs', 'mi1', 'album1']) assert.match(text, new RegExp(needle));
  assert.doesNotMatch(text, /mi2/);
});

test('elab: moves the calendar owner to the org and ends 6 memberships', () => {
  const steps = planTenantKeyGroupMigration(elab());
  assert.deepEqual(ofKind(steps, 'setCalendarOwner').map(s => [s.calendarKey, s.owner]), [['elab', 'org.elab']]);
  assert.equal(ofKind(steps, 'endMembership').length, 6);
});

test('p13: creates p13_all, no membership steps, reports p13_support as becoming hidden', () => {
  const steps = planTenantKeyGroupMigration(p13());
  assert.equal(ofKind(steps, 'createHiddenGroup')[0].groupKey, 'p13_all');
  assert.equal(ofKind(steps, 'endMembership').length, 0);
  assert.match(reports(steps), /p13_support.*hidden/);
});

test('p13: a support group without chatMode is switched to ask, as the last step', () => {
  const steps = planTenantKeyGroupMigration(p13());
  assert.deepEqual(ofKind(steps, 'setSupportAsk').map(s => [s.groupKey, s.chatMode]), [['p13_support', 'ask']]);
  assert.equal(kinds(steps).filter(k => k !== 'report').at(-1), 'setSupportAsk');
});

test('support already in ask, archived, or missing: no setSupportAsk', () => {
  for (const supportGroup of [
    { okey: 'p13_support', chatMode: 'ask' },
    { okey: 'p13_support', isArchived: true },
    undefined,
  ]) {
    assert.equal(ofKind(planTenantKeyGroupMigration(input('p13', { supportGroup })), 'setSupportAsk').length, 0);
  }
});

test('inactive memberships are not ended', () => {
  const steps = planTenantKeyGroupMigration(input('elab', {
    memberships: [membership('a', 'pa'), membership('b', 'pb', { dateOfExit: '20200101' }), membership('c', 'pc', { isArchived: true }), membership('d', 'pd', { dateOfExit: '20270101' })],
  }));
  assert.deepEqual(ofKind(steps, 'endMembership').map(s => s.membershipKey), ['a', 'd']);
});

test('order for every tenant: create < moveAlias < unlink < every endMembership < archive', () => {
  for (const i of [scs(), elab(), p13()]) {
    // setSupportAsk is step 6, independent of the room move (own test above)
    const k: string[] = kinds(planTenantKeyGroupMigration(i)).filter(x => x !== 'report' && x !== 'setCalendarOwner' && x !== 'setSupportAsk');
    const at = (kind: string) => k.indexOf(kind);
    const lastEnd = k.lastIndexOf('endMembership');
    assert.ok(at('createHiddenGroup') < at('moveAlias'), i.tenantId);
    assert.ok(at('moveAlias') < at('unlinkOldGroup'), i.tenantId);
    if (lastEnd >= 0) {
      assert.ok(at('unlinkOldGroup') < k.indexOf('endMembership'), i.tenantId);
      assert.ok(lastEnd < at('archiveGroup'), i.tenantId);
    }
    assert.ok(at('unlinkOldGroup') < at('archiveGroup'), i.tenantId);
    assert.equal(k[k.length - 1], 'archiveGroup', i.tenantId);
  }
});

test('moveAlias adds the new alias and removes the old one', () => {
  const [move] = ofKind(planTenantKeyGroupMigration(scs()), 'moveAlias');
  assert.equal(move.roomId, '!room:' + HOST);
  assert.equal(move.add, `#group_scs_all:${HOST}`);
  assert.equal(move.remove, `#group_scs:${HOST}`);
});

test('unlinkOldGroup clears the room id and hasChat on the old group; the archive step targets it too', () => {
  const steps = planTenantKeyGroupMigration(scs());
  assert.equal(ofKind(steps, 'unlinkOldGroup')[0].groupKey, 'scs');
  assert.equal(ofKind(steps, 'archiveGroup')[0].groupKey, 'scs');
});

test('never plans a delete of anything', () => {
  for (const s of planTenantKeyGroupMigration(scs())) assert.doesNotMatch(s.kind, /delete/i);
});

const migrated = (tenantId: string, rest: Partial<MigrationInput> = {}): MigrationInput => input(tenantId, {
  orgGroup: { okey: tenantId, name: 'Ganzer Verein', matrixRoomId: '', hasChat: false, isArchived: true, postPolicy: 'privileged' },
  hiddenGroup: { okey: tenantId + '_all', matrixRoomId: '!room:' + HOST, isArchived: false },
  aliases: { all: '!room:' + HOST, old: undefined },
  calendars: [{ okey: tenantId, owner: 'org.' + tenantId }],
  memberships: [membership('m1', 'p1', { dateOfExit: '20261201' })],
  ...rest,
});

test('already migrated state: only report steps', () => {
  for (const t of ['scs', 'elab', 'p13']) {
    const steps = planTenantKeyGroupMigration(migrated(t));
    assert.deepEqual([...new Set(kinds(steps))].filter(k => k !== 'report'), [], t);
  }
});

test('partial run after step 1: only the remaining steps are planned', () => {
  const steps = planTenantKeyGroupMigration(input('scs', {
    hiddenGroup: { okey: 'scs_all', matrixRoomId: '!room:' + HOST, isArchived: false },
    memberships: [membership('m1', 'p1')],
  }));
  assert.deepEqual(kinds(steps).filter(k => k !== 'report'), ['moveAlias', 'unlinkOldGroup', 'endMembership', 'archiveGroup']);
});

test('partial run after step 3: room id already moved off the old group', () => {
  const steps = planTenantKeyGroupMigration(input('scs', {
    orgGroup: { okey: 'scs', name: 'Ganzer Verein', matrixRoomId: '', hasChat: false },
    hiddenGroup: { okey: 'scs_all', matrixRoomId: '!room:' + HOST, isArchived: false },
    aliases: { all: '!room:' + HOST, old: undefined },
    memberships: [membership('m1', 'p1')],
  }));
  assert.deepEqual(kinds(steps).filter(k => k !== 'report'), ['endMembership', 'archiveGroup']);
});

test('old alias pointing at another room is left alone and reported', () => {
  const steps = planTenantKeyGroupMigration(input('scs', { aliases: { all: undefined, old: '!other:' + HOST } }));
  const [move] = ofKind(steps, 'moveAlias');
  assert.equal(move.remove, undefined);
  assert.match(reports(steps), /#group_scs:.*another room/);
});

test('blocker: scs_all already holds a different room -> no write steps', () => {
  const steps = planTenantKeyGroupMigration(input('scs', { hiddenGroup: { okey: 'scs_all', matrixRoomId: '!x:' + HOST, isArchived: false } }));
  assert.deepEqual([...new Set(kinds(steps))], ['report']);
  assert.ok(ofKind(steps, 'report').some(r => r.level === 'blocker'));
});

test('blocker: the new alias already points at a different room', () => {
  const steps = planTenantKeyGroupMigration(input('scs', { aliases: { all: '!x:' + HOST, old: '!room:' + HOST } }));
  assert.deepEqual([...new Set(kinds(steps))], ['report']);
  assert.ok(ofKind(steps, 'report').some(r => r.level === 'blocker'));
});

test('blocker: scs_all exists but is archived', () => {
  const steps = planTenantKeyGroupMigration(input('scs', { hiddenGroup: { okey: 'scs_all', matrixRoomId: '', isArchived: true } }));
  assert.ok(ofKind(steps, 'report').some(r => r.level === 'blocker'));
  assert.equal(ofKind(steps, 'archiveGroup').length, 0);
});

test('roomsNamedExactly: only an exact name match counts (the resolveGroupRoom name search)', () => {
  const rooms = [
    { room_id: '!a', name: 'scs' },
    { room_id: '!b', name: 'scs Vorstand' },
    { room_id: '!c', name: 'SCS' },
    { room_id: '!d' },
  ];
  assert.deepEqual(roomsNamedExactly(rooms, 'scs').map(r => r.room_id), ['!a']);
  assert.deepEqual(roomsNamedExactly(rooms, 'elab'), []);
});

test('relLogEntry matches getRelLogEntry: first entry, then appended', () => {
  assert.equal(relLogEntry('20261222', 'X'), '20261222:X');
  assert.equal(relLogEntry('20261222', 'X', '20200715:K->A'), '20200715:K->A,20261222:X');
});

test('endMembership carries relLog appended with the exit entry and relIsLast', () => {
  const steps = planTenantKeyGroupMigration(input('elab', { memberships: [membership('a', 'pa', { relLog: '20200715:K' }), membership('b', 'pb')] }));
  assert.deepEqual(ofKind(steps, 'endMembership').map(s => s.relLog), [`20200715:K,${TODAY}:X`, `${TODAY}:X`]);
});

test('existing <t>_all without a room: linked by updateHiddenGroup before the alias move; re-run is a no-op', () => {
  const steps = planTenantKeyGroupMigration(input('scs', { hiddenGroup: { okey: 'scs_all', matrixRoomId: '', isArchived: false } }));
  assert.deepEqual(kinds(steps).filter(k => k !== 'report'), ['updateHiddenGroup', 'moveAlias', 'unlinkOldGroup', 'archiveGroup']);
  assert.deepEqual(ofKind(steps, 'updateHiddenGroup')[0], { kind: 'updateHiddenGroup', groupKey: 'scs_all', matrixRoomId: '!room:' + HOST, hasChat: true, postPolicy: 'privileged', notifyType: 'memberOnly' });
  assert.equal(ofKind(steps, 'createHiddenGroup').length, 0);
  const again = planTenantKeyGroupMigration(migrated('scs'));
  assert.deepEqual([...new Set(kinds(again))].filter(k => k !== 'report'), []);
});

test('privileged old group + room-less existing <t>_all: the update carries postPolicy privileged; re-run is a no-op', () => {
  const steps = planTenantKeyGroupMigration(input('scs', { hiddenGroup: { okey: 'scs_all', matrixRoomId: '', isArchived: false, postPolicy: 'all' } }));
  const [update] = ofKind(steps, 'updateHiddenGroup');
  assert.equal(update.postPolicy, 'privileged');
  assert.equal(update.notifyType, 'memberOnly');
  assert.deepEqual([...new Set(kinds(planTenantKeyGroupMigration(migrated('scs', { hiddenGroup: { okey: 'scs_all', matrixRoomId: '!room:' + HOST, postPolicy: 'privileged' } }))))].filter(k => k !== 'report'), []);
});

test('privileged <t>_all wins over an open old group; the hidden notifyType wins, else the old one', () => {
  const open = { okey: 'scs', name: 'x', matrixRoomId: '!room:' + HOST, postPolicy: 'all', notifyType: 'membersAndMatchingVisibility' };
  const a = ofKind(planTenantKeyGroupMigration(input('scs', { orgGroup: open, hiddenGroup: { okey: 'scs_all', matrixRoomId: '', postPolicy: 'privileged' } })), 'updateHiddenGroup')[0];
  assert.equal(a.postPolicy, 'privileged');
  assert.equal(a.notifyType, 'membersAndMatchingVisibility');
  const b = ofKind(planTenantKeyGroupMigration(input('scs', { orgGroup: open, hiddenGroup: { okey: 'scs_all', matrixRoomId: '', notifyType: 'memberOnly' } })), 'updateHiddenGroup')[0];
  assert.equal(b.notifyType, 'memberOnly');
  assert.equal(b.postPolicy, 'all');
});
