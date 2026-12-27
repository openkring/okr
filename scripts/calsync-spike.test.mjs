import assert from 'node:assert/strict';
import { test } from 'node:test';

import { eventBody, hasCalendarScope, ownAnswer, renamePatch } from './calsync-spike.logic.mjs';

const read = { attendees: [{ email: 'a@x.ch', responseStatus: 'declined', comment: 'krank' }] };

test('new event has the user as only attendee, unanswered', () => {
  const body = eventBody('a@x.ch', new Date('2027-01-15T17:00:00Z'));
  assert.deepEqual(body.attendees, [{ email: 'a@x.ch', responseStatus: 'needsAction' }]);
  assert.equal(body.start.timeZone, 'Europe/Zurich');
  assert.equal(new Date(body.end.dateTime) - new Date(body.start.dateTime), 3_600_000);
  assert.equal(body.extendedProperties.private.kringKey, 'spike1');
});

test('an update keeps answer and note', () => {
  assert.deepEqual(renamePatch(read).attendees, read.attendees);
});

// On a second calendar Google's `self` flag means the calendar, not the person: match by address.
test('own answer is found by address, with and without note', () => {
  assert.deepEqual(ownAnswer(read, 'A@x.ch'), { status: 'declined', comment: 'krank' });
  assert.deepEqual(ownAnswer({ attendees: [{ email: 'a@x.ch', responseStatus: 'accepted' }] }, 'a@x.ch'),
    { status: 'accepted', comment: '' });
  assert.deepEqual(ownAnswer({}, 'a@x.ch'), { status: 'missing', comment: '' });
});

test('sign-in without the calendar permission is noticed', () => {
  assert.equal(hasCalendarScope('openid https://www.googleapis.com/auth/userinfo.email'), false);
  assert.equal(hasCalendarScope('openid https://www.googleapis.com/auth/calendar.app.created'), true);
});
