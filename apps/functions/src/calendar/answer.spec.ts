import { describe, expect, it } from 'vitest';
import { FieldValue } from 'firebase-admin/firestore';
import { Attendee, AvatarInfo } from '@okr/shared-models';
import { JITSI_DOMAIN } from '@okr/shared-constants';
import { allowedAnswers, signAnswer, signRespond } from './answer-link';
import { calendarUrlOf } from './answer-modes';
import { decideGuestMeetingAccess, onlineMeetingRoomName, passExpiry, type GuestMeetingDecision } from './online-meeting.logic';
import { REFUSAL_TEXT, failureText, presentedLinkOf, answerModeOf, guestJoinOutcome, joinRefusalText, joinUrlOf, meetingBlockOf, answerCommentDoc, answerResultText, decideAnswer, linkRefusal, responseCommentKey, selfAnswerAttendees, selfAnswerInvitationFields } from './answer';

const inv = { tenants: ['scs'], inviteeKey: 'p', caleventKey: 'e', state: 'pending' };
const event = { name: 'test2', startDate: '20261001', startTime: '11:00' };

describe('decideAnswer', () => {
  it('allows a pending invitation to a future event', () => expect(decideAnswer(inv, event, '20260930')).toBeUndefined());
  it('allows changing an earlier answer', () => {
    expect(decideAnswer({ ...inv, state: 'accepted' }, event, '20260930')).toBeUndefined();
    expect(decideAnswer({ ...inv, state: 'declined' }, event, '20260930')).toBeUndefined();
  });
  it('allows answering on the day itself', () => expect(decideAnswer(inv, event, '20261001')).toBeUndefined());
  it('refuses a deleted or archived invitation', () => {
    expect(decideAnswer(undefined, event, '20260930')).toBe('gone');
    expect(decideAnswer({ ...inv, isArchived: true }, event, '20260930')).toBe('gone');
  });
  it('refuses a locked invitation', () => expect(decideAnswer({ ...inv, isLocked: true }, event, '20260930')).toBe('locked'));
  it('refuses a deleted or archived event', () => {
    expect(decideAnswer(inv, undefined, '20260930')).toBe('eventGone');
    expect(decideAnswer(inv, { ...event, isArchived: true }, '20260930')).toBe('eventGone');
  });
  it('refuses a past event', () => expect(decideAnswer(inv, event, '20261002')).toBe('past'));
  it('allows answering while a multi-day event is running', () =>
    expect(decideAnswer(inv, { ...event, endDate: '20261003' }, '20261002')).toBeUndefined());
  it('refuses a multi-day event after its last day', () =>
    expect(decideAnswer(inv, { ...event, endDate: '20261003' }, '20261004')).toBe('past'));
  it('refuses a cancelled event', () => expect(decideAnswer(inv, { ...event, state: 'cancelled' }, '20260930')).toBe('cancelled'));
  it('refuses a locked event', () => expect(decideAnswer(inv, { ...event, isLocked: true }, '20260930')).toBe('locked'));
  // spec 1.240 (Ruling 21): an imported event is read-only, the Admin SDK path must refuse it too
  it('refuses an event imported from an external calendar', () =>
    expect(decideAnswer(inv, { ...event, externalUid: 'uid-1@example.org' }, '20260930')).toBe('imported'));
  it('allows an event whose externalUid is empty or missing (legacy doc)', () => {
    expect(decideAnswer(inv, { ...event, externalUid: '' }, '20260930')).toBeUndefined();
    expect(decideAnswer(inv, { ...event, externalUid: undefined }, '20260930')).toBeUndefined();
  });
  it('has a page text for the imported refusal', () => expect(REFUSAL_TEXT.imported.message).toContain('abonnierten Kalender'));
});

describe('answerResultText', () => {
  it('confirms a yes', () => expect(answerResultText('accepted', false).message).toBe('Du bist für den Anlass angemeldet.'));
  it('names the waiting list for a yes past the cap', () => expect(answerResultText('accepted', true).message).toContain('Warteliste'));
  it('confirms a no', () => expect(answerResultText('declined', false).message).toBe('Du hast für den Anlass abgesagt.'));
});

describe('linkRefusal', () => {
  it('accepts a valid link to an existing invitation', () => expect(linkRefusal(true, true, true)).toBeUndefined());
  it('reports a well-formed link to a missing invitation as gone (404)', () =>
    expect(linkRefusal(false, true, false)).toEqual({ reason: 'gone', status: 404 }));
  it('reports a malformed link to a missing invitation as invalid (403)', () =>
    expect(linkRefusal(false, false, false)).toEqual({ reason: 'invalid', status: 403 }));
  it('refuses a bad answer or a bad signature on an existing invitation as invalid (403)', () => {
    expect(linkRefusal(true, false, false)).toEqual({ reason: 'invalid', status: 403 });
    expect(linkRefusal(true, true, false)).toEqual({ reason: 'invalid', status: 403 });
  });
});

describe('REFUSAL_TEXT', () => {
  it('has a title and a message for every reason', () => {
    for (const reason of ['invalid', 'gone', 'locked', 'eventGone', 'past', 'cancelled'] as const) {
      expect(REFUSAL_TEXT[reason].title.length).toBeGreaterThan(0);
      expect(REFUSAL_TEXT[reason].message.length).toBeGreaterThan(0);
    }
  });
});

describe('responseCommentKey', () => {
  it('matches the client key', () => {
    expect(responseCommentKey('accepted')).toBe('@relationship/invitation/feature.comment.accepted');
    expect(responseCommentKey('declined')).toBe('@relationship/invitation/feature.comment.declined');
  });
});

describe('answerCommentDoc', () => {
  it('writes the comment on the invitation with the indexed author and date', () => {
    expect(answerCommentDoc('i1', 'p1', 'Ann Lee', 'accepted', '20261101120000', 'scs')).toEqual({
      parentKey: 'invitation.i1', isArchived: false, tenants: ['scs'],
      description: '@relationship/invitation/feature.comment.accepted',
      authorKey: 'p1', creationDateTime: '20261101120000', tags: '', attachmentKeys: [],
      index: 'ak:p1, d:20261101120000, pk:invitation.i1', authorName: 'Ann Lee',
    });
  });
});

// spec 1.180 R9: an invitee's own answer by mail replaces an answer given for them under a Vollmacht,
// so the stamp of the earlier delegated answer must not stay behind.
describe('selfAnswerAttendees', () => {
  const avatar = (key: string): AvatarInfo => ({ key, name1: key, name2: '', modelType: 'person', type: '', subType: '', label: '' });
  it('removes the delegated stamp from the invitee', () => {
    const before: Attendee[] = [
      { person: avatar('p1'), state: 'accepted', actedByKey: 'g1' },
      { person: avatar('p2'), state: 'accepted', actedByKey: 'g2' },
    ];
    const after = selfAnswerAttendees(before, avatar('p1'), 'declined');
    const p1 = after.find(a => a.person.key === 'p1');
    expect(p1?.state).toBe('declined');
    expect(p1 && 'actedByKey' in p1).toBe(false);
    expect(after.find(a => a.person.key === 'p2')?.actedByKey).toBe('g2');   // others keep theirs
  });
  it('adds a new attendee without a stamp', () => {
    const after = selfAnswerAttendees([], avatar('p1'), 'accepted');
    expect(after).toHaveLength(1);
    expect('actedByKey' in after[0]).toBe(false);
  });
});

describe('selfAnswerInvitationFields', () => {
  it('writes state and respondedAt and deletes actedByKey', () => {
    const fields = selfAnswerInvitationFields('accepted', '20261101120000');
    expect(fields.state).toBe('accepted');
    expect(fields.respondedAt).toBe('20261101120000');
    expect(fields.actedByKey.isEqual(FieldValue.delete())).toBe(true);
  });
});

describe('answerModeOf', () => {
  it('format=ics is the calendar download', () => expect(answerModeOf({ format: 'ics' })).toBe('ics'));
  it('join=1 is the join mode', () => expect(answerModeOf({ join: '1' })).toBe('join'));
  it('nothing is the page', () => expect(answerModeOf({})).toBe('page'));
  it('other values are the page', () => {
    expect(answerModeOf({ format: 'pdf' })).toBe('page');
    expect(answerModeOf({ join: 'yes' })).toBe('page');
    expect(answerModeOf({ join: ['1'] })).toBe('page');
  });
});

describe('meetingBlockOf', () => {
  const joinUrl = 'https://f/x?join=1';
  const refused = (reason: Exclude<GuestMeetingDecision, { granted: true }>['reason']): GuestMeetingDecision => ({ granted: false, reason });
  it('too-early → before with opensAt', () =>
    expect(meetingBlockOf({ granted: false, reason: 'too-early', opensAt: '20261201184500' }, joinUrl)).toEqual({ kind: 'before', opensAt: '20261201184500' }));
  it('granted → open with the join link', () =>
    expect(meetingBlockOf({ granted: true, window: { opensAt: 'a', closesAt: 'b' } }, joinUrl)).toEqual({ kind: 'open', joinUrl }));
  it('over → over', () => expect(meetingBlockOf(refused('over'), joinUrl)).toEqual({ kind: 'over' }));
  it('everything else → no block', () => {
    for (const reason of ['gone', 'cancelled', 'not-enabled', 'not-online', 'not-found', 'not-member'] as const) {
      expect(meetingBlockOf(refused(reason), joinUrl)).toBeUndefined();
    }
  });
  it('all-day online meeting shows no meeting block', () => {
    const d = decideGuestMeetingAccess({
      invitation: { tenants: ['scs'] },
      event: { tenants: ['scs'], isOnlineMeeting: true, startDate: '20261201', startTime: '', durationMinutes: 0, fullDay: true },
      videoOn: true, now: '20261201120000',
    });
    expect(d).toMatchObject({ granted: false, reason: 'not-online' });
    expect(meetingBlockOf(d, joinUrl)).toBeUndefined();
  });
});

describe('joinUrlOf', () => {
  it('adds join=1 to the respond link', () => {
    const url = new URL(joinUrlOf('https://f/invitationAnswer?i=inv1&s=a-b_c'));
    expect(url.searchParams.get('join')).toBe('1');
    expect(url.searchParams.get('i')).toBe('inv1');
    expect(url.searchParams.get('s')).toBe('a-b_c');
  });
});

describe('joinRefusalText', () => {
  it('too early names the opening', () => expect(joinRefusalText('too-early', '20261201184500').message).toBe('Der Video-Raum öffnet am 01.12.2026 um 18:45.'));
  it('over', () => expect(joinRefusalText('over').message).toBe('Das Treffen ist vorbei.'));
  it('cancelled is the cancelled text', () => expect(joinRefusalText('cancelled')).toEqual(REFUSAL_TEXT.cancelled));
  it('gone is the gone text', () => expect(joinRefusalText('gone')).toEqual(REFUSAL_TEXT.gone));
  it('no video room otherwise', () => {
    for (const reason of ['not-enabled', 'not-online', 'not-found', 'not-member'] as const) {
      expect(joinRefusalText(reason).message).toBe('Für diesen Anlass gibt es keinen Video-Raum.');
    }
  });
});

describe('guestJoinOutcome', () => {
  const SECRET = 'jitsi-secret';
  const guestInv = { tenants: ['scs'], inviteeKey: 'p1', caleventKey: 'e1', state: 'pending', inviteeFirstName: 'Anna', inviteeLastName: 'Muster' };
  const onlineEvent = { tenants: ['scs'], name: 'Vorstand', isOnlineMeeting: true, startDate: '20261201', startTime: '19:00', durationMinutes: 60, fullDay: false };
  const NOW_EPOCH = 1_800_000_000;
  const input = (o: Partial<Parameters<typeof guestJoinOutcome>[0]> = {}): Parameters<typeof guestJoinOutcome>[0] => ({
    inv: guestInv, eventData: onlineEvent, videoOn: true, nowWall: '20261201190000', nowEpoch: NOW_EPOCH, jitsiSecret: SECRET, ...o,
  });
  const claims = (location: string): Record<string, any> => {
    const jwt = new URL(location).searchParams.get('jwt') ?? '';
    return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
  };

  it('inside the window: redirects into the members\' room with a guest pass', () => {
    const out = guestJoinOutcome(input());
    if (!('redirect' in out)) throw new Error('expected a redirect');
    const room = onlineMeetingRoomName('scs', 'e1', SECRET);
    expect(out.redirect.startsWith(`https://${JITSI_DOMAIN}/${room}?jwt=`)).toBe(true);
    const c = claims(out.redirect);
    expect(c['room']).toBe(room);
    expect(c['context'].user).toEqual({ id: 'p1', name: 'Anna Muster (Gast)', moderator: false });
    expect(c['nbf']).toBe(NOW_EPOCH - 60);
    expect(c['exp']).toBe(passExpiry(NOW_EPOCH, '20261201190000', '20261201203000'));
  });
  it('does not ask whether the invitation can be answered: locked, declined, past answer cut-off still join', () => {
    const out = guestJoinOutcome(input({ inv: { ...guestInv, isLocked: true, state: 'declined' }, eventData: { ...onlineEvent, isLocked: true } }));
    expect('redirect' in out).toBe(true);
  });
  it('join inside window on the day after start', () => {
    const out = guestJoinOutcome(input({ eventData: { ...onlineEvent, startTime: '23:30', durationMinutes: 90 }, nowWall: '20261202003000' }));
    expect('redirect' in out).toBe(true);
  });
  it('too early: the opening time, no redirect', () => {
    expect(guestJoinOutcome(input({ nowWall: '20261201180000' }))).toEqual(joinRefusalText('too-early', '20261201184500'));
  });
  it('over', () => expect(guestJoinOutcome(input({ nowWall: '20261201210000' }))).toEqual(joinRefusalText('over')));
  it('archived invitation: gone', () => expect(guestJoinOutcome(input({ inv: { ...guestInv, isArchived: true } }))).toEqual(REFUSAL_TEXT.gone));
  it('event of another tenant: no video room', () =>
    expect(guestJoinOutcome(input({ eventData: { ...onlineEvent, tenants: ['kring'] } }))).toEqual(joinRefusalText('not-found')));
  it('invitation with two tenants: no video room', () =>
    expect(guestJoinOutcome(input({ inv: { ...guestInv, tenants: ['scs', 'kring'] } }))).toEqual(joinRefusalText('not-found')));
  it('video off: no video room', () => expect(guestJoinOutcome(input({ videoOn: false }))).toEqual(joinRefusalText('not-enabled')));
  it('cancelled: the cancelled text', () => expect(guestJoinOutcome(input({ eventData: { ...onlineEvent, state: 'cancelled' } }))).toEqual(REFUSAL_TEXT.cancelled));
  it('missing invitee key: no pass', () => expect('redirect' in guestJoinOutcome(input({ inv: { ...guestInv, inviteeKey: '' } }))).toBe(false));
});

describe('presentedLinkOf (page links reuse the presented signature)', () => {
  const BASE = 'https://europe-west6-p.cloudfunctions.net/invitationAnswer';
  const SECRET = 'link-secret';
  const params = (url: string) => new URL(url).searchParams;

  it('respond link: keeps i and s, no a', () => {
    const link = presentedLinkOf(BASE, 'inv1', 'resp-sig', '');
    expect(params(link).get('i')).toBe('inv1');
    expect(params(link).get('s')).toBe('resp-sig');
    expect(params(link).has('a')).toBe(false);
    expect(params(link).has('format')).toBe(false);
    expect(params(link).has('join')).toBe(false);
  });
  it('respond link equals the link the email embeds when the presented signature is the respond one', () => {
    const sig = signRespond('inv1', 'p1', SECRET);
    const email = new URL(BASE); email.searchParams.set('i', 'inv1'); email.searchParams.set('s', sig);
    expect(presentedLinkOf(BASE, 'inv1', sig, '')).toBe(email.toString());
  });
  it('legacy link: keeps its a', () => expect(params(presentedLinkOf(BASE, 'inv1', 'leg-sig', 'decline')).get('a')).toBe('decline'));
  it('drops an a that is not an answer', () => expect(params(presentedLinkOf(BASE, 'inv1', 'sig', 'x')).has('a')).toBe(false));
  it('join and calendar links keep i, s, a and only add their switch', () => {
    const link = presentedLinkOf(BASE, 'inv1', 'leg-sig', 'accept');
    const join = params(joinUrlOf(link));
    const ics = params(calendarUrlOf(link));
    for (const p of [join, ics]) {
      expect(p.get('i')).toBe('inv1');
      expect(p.get('s')).toBe('leg-sig');
      expect(p.get('a')).toBe('accept');
    }
    expect(join.get('join')).toBe('1');
    expect(ics.get('format')).toBe('ics');
    expect([...join.keys()].sort()).toEqual(['a', 'i', 'join', 's']);
  });
  it('a legacy link with join=1 still passes allowedAnswers, and only for its own answer', () => {
    const sig = signAnswer('inv1', 'p1', 'decline', SECRET);
    const join = params(joinUrlOf(presentedLinkOf(BASE, 'inv1', sig, 'decline')));
    expect(answerModeOf(Object.fromEntries(join))).toBe('join');
    expect(allowedAnswers(join.get('i')!, 'p1', join.get('s')!, SECRET, join.get('a')!)).toEqual(['decline']);
    // a tampered a fails like any bad link: no answer allowed, so linkRefusal refuses
    expect(allowedAnswers('inv1', 'p1', sig, SECRET, 'accept')).toEqual([]);
    expect(allowedAnswers('inv1', 'p1', sig, SECRET, '')).toEqual([]);
  });
  it('a legacy link with format=ics is the ics mode and passes allowedAnswers', () => {
    const sig = signAnswer('inv1', 'p1', 'accept', SECRET);
    const ics = params(calendarUrlOf(presentedLinkOf(BASE, 'inv1', sig, 'accept')));
    expect(answerModeOf(Object.fromEntries(ics))).toBe('ics');
    expect(allowedAnswers('inv1', 'p1', ics.get('s')!, SECRET, ics.get('a')!)).toEqual(['accept']);
  });
});

describe('failureText', () => {
  it('keeps the answer wording for the answer page and the POST', () => {
    expect(failureText('page')).toEqual({
      title: 'Das hat nicht geklappt',
      message: 'Deine Antwort konnte nicht gespeichert werden. Versuch es bitte nochmals oder antworte in der App.',
    });
  });

  it('speaks of the calendar file for the download', () => {
    expect(failureText('ics')).toEqual({ title: 'Das hat nicht geklappt', message: 'Die Kalenderdatei konnte nicht erstellt werden. Versuch es bitte nochmals.' });
  });

  it('speaks of the video room for «Beitreten»', () => {
    expect(failureText('join')).toEqual({ title: 'Das hat nicht geklappt', message: 'Der Video-Raum konnte nicht geöffnet werden. Versuch es bitte nochmals.' });
  });
});
