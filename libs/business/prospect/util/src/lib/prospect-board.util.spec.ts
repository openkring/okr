import { describe, expect, it } from 'vitest';
import { PROSPECT_STAGES, ProspectModel, ProspectStage } from '@okr/shared-models';
import { StageOption } from './prospect-categories';
import { canDrag, prospectBoard } from './prospect-board.util';

const option = (key: ProspectStage, hidden = false): StageOption => ({ key, label: key, icon: 'x', color: 'dark', hidden });
const options = (hiddenKeys: ProspectStage[] = []): StageOption[] =>
  PROSPECT_STAGES.map((k) => option(k, hiddenKeys.includes(k)));
const lead = (over: Partial<ProspectModel> = {}): ProspectModel =>
  Object.assign(new ProspectModel('kring'), { okey: 'p', name: 'A', stage: 'new' }, over);

describe('prospectBoard', () => {
  it('gives six columns without data', () => {
    expect(prospectBoard([], options())).toHaveLength(6);
  });

  it('shows a hidden stage only when it holds a lead', () => {
    expect(prospectBoard([], options(['trial'])).map((c) => c.stage.key)).not.toContain('trial');
    const board = prospectBoard([lead({ stage: 'trial' })], options(['trial']));
    expect(board.find((c) => c.stage.key === 'trial')?.prospects).toHaveLength(1);
  });

  it('leaves out withdrawn and archived leads', () => {
    const board = prospectBoard([lead({ status: 'withdrawn' }), lead({ isArchived: true })], options());
    expect(board.every((c) => c.prospects.length === 0)).toBe(true);
  });

  it('orders cards by next step', () => {
    const board = prospectBoard([
      lead({ okey: 'b', name: 'B', nextStepDate: '20261210' }),
      lead({ okey: 'a', name: 'A', nextStepDate: '20261201' }),
    ], options());
    expect(board[0].prospects.map((p) => p.okey)).toEqual(['a', 'b']);
  });

  it('puts a legacy lead without stage into new, or customer when converted', () => {
    const board = prospectBoard([lead({ stage: '' as ProspectStage }), lead({ stage: '' as ProspectStage, status: 'converted' })], options());
    expect(board.find((c) => c.stage.key === 'new')?.prospects).toHaveLength(1);
    expect(board.find((c) => c.stage.key === 'customer')?.prospects).toHaveLength(1);
  });
});

describe('canDrag', () => {
  it('refuses withdrawn leads', () => {
    expect(canDrag(lead())).toBe(true);
    expect(canDrag(lead({ status: 'withdrawn' }))).toBe(false);
  });
});
