import { expect, it } from 'vitest';

import { CongratsModel } from '@okr/shared-models';

import { applyStarter } from './congrats-starter';

it.each([
  ['birthday', 'balloons', 'birthday'], ['anniversary', 'fireworks', 'fanfare'], ['wedding', 'hearts', 'musicbox'], ['thanks', 'stars', 'musicbox'],
] as const)('the starter %s sets the texts, %s and %s only', (starter, design, sound) => {
  const card = { ...new CongratsModel('t1'), recipientKey: 'p1', date: '20270102', linkUrl: 'https://x.ch', filePath: 'f', title: 'old' };
  const before = structuredClone(card);
  expect(applyStarter(card, starter, { title: 'T', text: 'X' })).toEqual({ ...before, title: 'T', text: 'X', design, sound });
  expect(card).toEqual(before);
});
