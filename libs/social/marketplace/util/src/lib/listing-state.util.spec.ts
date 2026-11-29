import { describe, expect, it } from 'vitest';

import { ListingModel, ListingState, MarketplaceBoardModel } from '@okr/shared-models';

import { applyListingAction, getListingActions } from './listing-state.util';

const board = (requiresApproval = false) => {
  const b = new MarketplaceBoardModel('scs');
  b.requiresApproval = requiresApproval;
  return b;
};
const listing = (state: ListingState) => {
  const l = new ListingModel('scs');
  l.state = state;
  return l;
};

describe('getListingActions', () => {
  it('author on a draft without approval: publish, edit, remove', () => {
    expect(getListingActions(listing('draft'), board(), ['author'])).toEqual(['publish', 'edit', 'remove']);
  });
  it('author on a draft with approval: submit, edit, remove', () => {
    expect(getListingActions(listing('draft'), board(true), ['author'])).toEqual(['submit', 'edit', 'remove']);
  });
  it('author on submitted: remove only (no edit while waiting)', () => {
    expect(getListingActions(listing('submitted'), board(true), ['author'])).toEqual(['remove']);
  });
  it('board admin only, draft: edit, remove (no publish/submit)', () => {
    expect(getListingActions(listing('draft'), board(), ['boardAdmin'])).toEqual(['edit', 'remove']);
    expect(getListingActions(listing('draft'), board(true), ['boardAdmin'])).toEqual(['edit', 'remove']);
  });
  it('board admin only, submitted: approve, reject, edit, remove', () => {
    expect(getListingActions(listing('submitted'), board(true), ['boardAdmin'])).toEqual(['approve', 'reject', 'edit', 'remove']);
  });
  it('board admin only, open and reserved: close, edit, remove (no reserve/unreserve)', () => {
    expect(getListingActions(listing('open'), board(), ['boardAdmin'])).toEqual(['close', 'edit', 'remove']);
    expect(getListingActions(listing('reserved'), board(), ['boardAdmin'])).toEqual(['close', 'edit', 'remove']);
  });
  it('board admin only, closed: reopen, edit, remove', () => {
    expect(getListingActions(listing('closed'), board(), ['boardAdmin'])).toEqual(['reopen', 'edit', 'remove']);
  });
  it('author and board admin together on open: deduplicated, fixed order', () => {
    expect(getListingActions(listing('open'), board(), ['author', 'boardAdmin'])).toEqual(['reserve', 'close', 'edit', 'remove']);
  });
  it('author and board admin together on submitted', () => {
    expect(getListingActions(listing('submitted'), board(true), ['author', 'boardAdmin'])).toEqual(['approve', 'reject', 'edit', 'remove']);
  });
  it('author on open: reserve, close, edit, remove', () => {
    expect(getListingActions(listing('open'), board(), ['author'])).toEqual(['reserve', 'close', 'edit', 'remove']);
  });
  it('author on reserved: unreserve, close, edit, remove', () => {
    expect(getListingActions(listing('reserved'), board(), ['author'])).toEqual(['unreserve', 'close', 'edit', 'remove']);
  });
  it('author on closed: reopen, remove, never edit', () => {
    const actions = getListingActions(listing('closed'), board(), ['author']);
    expect(actions).toEqual(['reopen', 'remove']);
    expect(actions).not.toContain('edit');
  });
  it('a member gets nothing on any state', () => {
    for (const s of ['draft', 'submitted', 'open', 'reserved', 'placed', 'closed'] as ListingState[]) {
      expect(getListingActions(listing(s), board(), ['member'])).toEqual([]);
    }
  });
  it('never offers a placed transition', () => {
    for (const s of ['draft', 'submitted', 'open', 'reserved', 'closed'] as ListingState[]) {
      expect(getListingActions(listing(s), board(), ['author', 'boardAdmin']).join()).not.toContain('place');
    }
  });
});

describe('applyListingAction', () => {
  const t = '20261129120000';
  it('close sets closed + closedAt, without mutating the input', () => {
    const l = listing('open');
    const r = applyListingAction(l, 'close', t);
    expect(r).toMatchObject({ state: 'closed', closedAt: t });
    expect(l.state).toBe('open');
  });
  it('reopen sets open, openedAt, clears closedAt', () => {
    const l = listing('closed');
    l.closedAt = '20260101000000';
    expect(applyListingAction(l, 'reopen', t)).toMatchObject({ state: 'open', openedAt: t, closedAt: '' });
  });
  it('reject returns to draft', () => {
    expect(applyListingAction(listing('submitted'), 'reject', t).state).toBe('draft');
  });
  it('publish and approve open the listing', () => {
    expect(applyListingAction(listing('draft'), 'publish', t)).toMatchObject({ state: 'open', openedAt: t });
    expect(applyListingAction(listing('submitted'), 'approve', t)).toMatchObject({ state: 'open', openedAt: t });
  });
  it('submit, reserve, unreserve', () => {
    expect(applyListingAction(listing('draft'), 'submit', t).state).toBe('submitted');
    expect(applyListingAction(listing('open'), 'reserve', t).state).toBe('reserved');
    expect(applyListingAction(listing('reserved'), 'unreserve', t).state).toBe('open');
  });
});
