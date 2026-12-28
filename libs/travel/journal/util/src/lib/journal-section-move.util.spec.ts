import { describe, expect, it } from 'vitest';
import { JournalChange } from '@okr/shared-models';
import { conflictCopyKey } from './journal-conflict.util';
import { commentsOf, digestOf } from './journal-guest.util';
import { feedbackFootprints, footprintReactionCount, reactionKey } from './journal-feedback.util';
import { formatHlc } from './journal-hlc.util';
import { JournalState, materialize } from './journal-merge.util';
import { JOURNAL_SECTION_TYPES } from './journal-section.util';
import { moveTargets, sectionMoveRecords } from './journal-section-move.util';
import { footprintsOf, FootprintView, sectionFootprintKey } from './journal-view.util';

let n = 0;
function rec(p: Pick<JournalChange, 'entity' | 'entityKey' | 'op'> & Partial<JournalChange>, authorKey = 'bruno'): JournalChange {
  n += 1;
  return {
    id: `r${n}`, journalKey: 'j1', deviceId: 'dev-a', seq: n,
    hlc: formatHlc({ wall: 1000 + n, counter: 0, deviceId: 'dev-a' }), authorKey, fields: {}, ...p,
  };
}

const footprint = (key: string, date: string, publishState = 'draft') =>
  rec({ entity: 'footprint', entityKey: key, op: 'create', fields: { journalKey: 'j1', title: key, date, publishState } });
const section = (key: string, footprintKey: string, order: string, fields: Record<string, unknown> = {}) =>
  rec({ entity: 'section', entityKey: key, op: 'create', fields: { footprintKey, type: 'article', title: key, order, ...fields } });
const cover = (imageKey: string) => ({ type: 'hero', p_hero: { label: imageKey } });

const fpOf = (state: JournalState, key: string): FootprintView => footprintsOf(state, 'j1').find((f) => f.key === key) as FootprintView;
const keysOf = (state: JournalState, key: string): string[] => fpOf(state, key).sections.map((s) => s.key);

/** The change log after `sectionKey` was moved from `from` to `to`, by `authorKey`. */
function moved(log: JournalChange[], sectionKey: string, from: string, to: string, authorKey = 'bruno'): JournalChange[] {
  const state = materialize(log);
  const view = fpOf(state, from).sections.find((s) => s.key === sectionKey);
  if (!view) throw new Error(`no section ${sectionKey} in ${from}`);
  return [...log, ...sectionMoveRecords(state, view, fpOf(state, to)).map((r) => rec({ entity: 'section', op: 'set', ...r }, authorKey))];
}

describe('section move', () => {
  it('offers every other footprint, drafts included', () => {
    const footprints = footprintsOf(materialize([footprint('f1', '20270101'), footprint('f2', '20270102', 'published'), footprint('f3', '20270103')]), 'j1');
    expect(moveTargets(footprints, 'f1').map((f) => [f.key, f.publishState])).toEqual([['f2', 'published'], ['f3', 'draft']]);
    expect(moveTargets(footprints.slice(0, 1), 'f1')).toEqual([]);
  });

  it('puts a section of every type at the end of the target and takes it out of its footprint, content unchanged', () => {
    for (const type of JOURNAL_SECTION_TYPES) {
      const log = [
        footprint('f1', '20270101'), footprint('f2', '20270102'), section('a', 'f2', 'V'), section('b', 'f2', 'k'), section('stay', 'f1', 'A'),
        section('s', 'f1', 'B', { type, htmlContent: '<p>x</p>', p_images: [{ label: 'img1' }], p_track: { trackKey: 't1' } }),
      ];
      const before = fpOf(materialize(log), 'f1').sections.find((s) => s.key === 's');
      const state = materialize(moved(log, 's', 'f1', 'f2'));
      expect(keysOf(state, 'f1')).toEqual(['stay']);
      const after = fpOf(state, 'f2').sections;
      expect(after.map((s) => s.key).sort()).toEqual(['a', 'b', 's']);
      const view = after.find((s) => s.key === 's');
      expect(after.every((s) => s === view || s.order < (view?.order ?? ''))).toBe(true);
      expect(view).toEqual({ ...before, order: view?.order });
    }
  });

  it('moves into a footprint without sections, and back again by another author', () => {
    const log = moved([footprint('f1', '20270101'), footprint('f2', '20270102'), section('s', 'f1', 'V')], 's', 'f1', 'f2', 'anna');
    expect(keysOf(materialize(log), 'f2')).toEqual(['s']);
    expect(sectionFootprintKey(materialize(log), 's')).toBe('f2');
    const back = materialize(moved(log, 's', 'f2', 'f1'));
    expect(keysOf(back, 'f1')).toEqual(['s']);
    expect(keysOf(back, 'f2')).toEqual([]);
  });

  it('two authors moving the same section at once leave it in exactly one footprint', () => {
    const log = [footprint('f1', '20270101'), footprint('f2', '20270102'), footprint('f3', '20270103'), section('s', 'f1', 'V')];
    const toF2 = moved(log, 's', 'f1', 'f2');
    const toF3 = moved(log, 's', 'f1', 'f3', 'anna');
    const state = materialize([...toF2, ...toF3.slice(log.length)]);
    expect(['f1', 'f2', 'f3'].map((k) => keysOf(state, k))).toEqual([[], [], ['s']]);
  });

  it('a hero with a cover leads a target whose own hero is still empty; the empty one is not removed', () => {
    const log = [footprint('f1', '20270101'), footprint('f2', '20270102'), section('h1', 'f1', 'A', cover('img1')), section('h2', 'f2', 'V', { type: 'hero' }), section('a', 'f2', 'k')];
    expect(keysOf(materialize(moved(log, 'h1', 'f1', 'f2')), 'f2')).toEqual(['h1', 'h2', 'a']);
  });

  it('a hero goes behind a hero that has a cover', () => {
    const log = [footprint('f1', '20270101'), footprint('f2', '20270102'), section('h1', 'f1', 'A', cover('img1')), section('h2', 'f2', 'V', cover('img2')), section('a', 'f2', 'k')];
    const state = materialize(moved(log, 'h1', 'f1', 'f2'));
    expect(keysOf(state, 'f2')).toEqual(['h2', 'h1', 'a']); // heroes are listed first
    expect(fpOf(state, 'f2').sections[1].order > 'k').toBe(true); // the page shows it by its order: last
  });

  it('a section and its conflict copy move together, whichever was chosen, the sorted copy to the end too', () => {
    const create = section('s', 'f1', 'V', { htmlContent: 'old' });
    const mine = rec({ entity: 'section', entityKey: 's', op: 'set', fields: { htmlContent: 'mine' }, bases: { htmlContent: create.hlc } });
    const theirs = rec({ entity: 'section', entityKey: 's', op: 'set', fields: { htmlContent: 'theirs' }, bases: { htmlContent: create.hlc } }, 'anna');
    const copy = conflictCopyKey('s', mine.hlc);
    const log = [footprint('f1', '20270101'), footprint('f2', '20270102'), section('a', 'f2', 'k'), create, mine, theirs,
      rec({ entity: 'section', entityKey: copy, op: 'set', fields: { order: 'B' } })];
    expect(keysOf(materialize(log), 'f1')).toEqual([copy, 's']);
    for (const chosen of ['s', copy]) {
      const state = materialize(moved(log, chosen, 'f1', 'f2'));
      expect(keysOf(state, 'f1')).toEqual([]);
      expect(keysOf(state, 'f2')).toEqual(['a', 's', copy]);
      expect(sectionFootprintKey(state, copy)).toBe('f2');
    }
  });
});

describe('feedback after a move', () => {
  const comment = (key: string, parentKey: string | undefined) =>
    rec({ entity: 'comment', entityKey: key, op: 'create', fields: { ...(parentKey ? { parentKey } : {}), footprintKey: 'f1', text: key, authorName: 'Anna', createdAt: '2027-01-14' } }, 'anna');
  const like = reactionKey({ kind: 'section', id: 's' }, 'anna', '👍') as string;
  const log = [
    footprint('f1', '20270101', 'published'), footprint('f2', '20270102', 'published'),
    section('s', 'f1', 'V', { p_images: [{ label: 'img1' }, { label: 'both' }] }), section('stay', 'f1', 'k', { p_images: [{ label: 'both' }] }),
    comment('onSection', 'section.s'), comment('onImage', 'image.img1'), comment('onSharedImage', 'image.both'), comment('onGone', 'image.gone'), comment('old', undefined),
    rec({ entity: 'reaction', entityKey: like, op: 'create', fields: { parentKey: 'section.s', footprintKey: 'f1', emoji: '👍', active: true, createdAt: '2027-01-14' } }, 'anna'),
  ];
  const keys = (state: JournalState, fp: string) => commentsOf(state, fp).map((c) => c.key).sort();

  it('stays where it was written while nothing moved', () => {
    const state = materialize(log);
    expect(keys(state, 'f1')).toEqual(['old', 'onGone', 'onImage', 'onSection', 'onSharedImage']);
    expect(footprintReactionCount(state, 'f1')).toBe(1);
  });

  it('follows the section and the images only it shows', () => {
    const after = moved(log, 's', 'f1', 'f2');
    const state = materialize(after);
    expect(keys(state, 'f2')).toEqual(['onImage', 'onSection']);
    expect(keys(state, 'f1')).toEqual(['old', 'onGone', 'onSharedImage']);
    expect([footprintReactionCount(state, 'f1'), footprintReactionCount(state, 'f2')]).toEqual([0, 1]);
    expect(feedbackFootprints(state)({ parentKey: 'section.unknown', footprintKey: 'f1' })).toBe('f1');
  });

  it('the guest digest reports the target as updated, with the comments of the section', () => {
    const after = moved(log, 's', 'f1', 'f2');
    const news = after.filter((r) => r.entity === 'comment' || (r.entity === 'section' && r.op === 'set'));
    expect(digestOf(news, materialize(after), 'j1').map((i) => [i.footprintKey, i.updated, i.newComments])).toEqual([['f1', false, 3], ['f2', true, 2]]);
  });
});
