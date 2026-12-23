import { describe, expect, it } from 'vitest';

import { withoutBlocked, withoutBlockedPreviews } from './blocked.util';

const blocked = new Set(['@b:x']);
const messages = [{ sender: '@a:x' }, { sender: '@b:x' }];

describe('withoutBlocked', () => {
  it('drops messages of blocked senders', () => {
    expect(withoutBlocked(messages, blocked)).toEqual([{ sender: '@a:x' }]);
  });

  it('keeps the list unchanged when nobody is blocked', () => {
    expect(withoutBlocked(messages, new Set())).toBe(messages);
    expect(withoutBlocked(messages, undefined)).toBe(messages);
  });
});

describe('withoutBlockedPreviews', () => {
  it('removes only the preview of a blocked sender', () => {
    const rooms = [{ id: 1, lastMessage: { sender: '@a:x' } }, { id: 2, lastMessage: { sender: '@b:x' } }, { id: 3 }];
    expect(withoutBlockedPreviews(rooms, blocked)).toEqual([rooms[0], { id: 2, lastMessage: undefined }, rooms[2]]);
  });
});
