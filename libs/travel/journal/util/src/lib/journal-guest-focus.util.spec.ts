import { describe, expect, it } from 'vitest';

import { GuestFocus } from './journal-guest-focus.util';

/** What the focus does for each address the guest moves to; '' = the overview, undefined = nothing is loaded. */
const moves = (...views: (string | undefined)[]) => {
  const focus = new GuestFocus();
  return views.map((view) => focus.moveTo(view));
};

describe('GuestFocus', () => {
  it('leaves the focus alone on the overview, also while the journal loads', () => {
    expect(moves(undefined, '', '', undefined, '')).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('goes to the heading of what opens and back to what opened it', () => {
    expect(moves('', 'album', '', 'p1', '')).toEqual([undefined, 'heading', { opener: 'album' }, 'heading', { opener: 'p1' }]);
  });

  it('goes back to the first one when a page led to another', () => {
    expect(moves('', 'p1', 'p2', '')).toEqual([undefined, 'heading', 'heading', { opener: 'p1' }]);
  });

  it('works for a page opened directly, too', () => {
    expect(moves(undefined, 'p1', '')).toEqual([undefined, 'heading', { opener: 'p1' }]);
  });

  it('does nothing twice', () => {
    expect(moves('', 'p1', 'p1', '', '')).toEqual([undefined, 'heading', undefined, { opener: 'p1' }, undefined]);
  });

  it('stays put when the journal fails and comes back with the same page', () => {
    expect(moves('p1', undefined, 'p1')).toEqual(['heading', undefined, undefined]);
  });
});
