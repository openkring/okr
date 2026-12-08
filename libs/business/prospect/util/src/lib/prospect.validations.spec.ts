import { describe, expect, it } from 'vitest';
import { ProspectModel } from '@okr/shared-models';
import { prospectValidations } from './prospect.validations';

const model = (over: Partial<ProspectModel> = {}): ProspectModel =>
  Object.assign(new ProspectModel('kring'), { okey: 'p1', name: 'Turnverein Musterhausen' }, over);

const run = (m: ProspectModel) => prospectValidations(m, 'kring', 'tags');

describe('prospectValidations', () => {
  it('accepts a minimal valid prospect', () => {
    expect(run(model()).isValid()).toBe(true);
  });

  it('requires a name', () => {
    const r = run(model({ name: '' }));
    expect(r.isValid()).toBe(false);
    expect(r.getErrors('name').length).toBeGreaterThan(0);
  });

  it('requires a lostReason when the stage is lost', () => {
    const r = run(model({ stage: 'lost', lostReason: '' }));
    expect(r.isValid()).toBe(false);
    expect(r.getErrors('lostReason').length).toBeGreaterThan(0);
  });

  it('accepts lost with a reason, and a blank reason on other stages', () => {
    expect(run(model({ stage: 'lost', lostReason: 'Kein Budget' })).isValid()).toBe(true);
    expect(run(model({ stage: 'demo', lostReason: '' })).isValid()).toBe(true);
  });

  it('accepts an empty website and http(s) urls', () => {
    expect(run(model({ website: '' })).isValid()).toBe(true);
    expect(run(model({ website: 'https://example.ch' })).isValid()).toBe(true);
    expect(run(model({ website: 'http://example.ch/x' })).isValid()).toBe(true);
  });

  it('rejects a website that is not an http(s) url', () => {
    for (const website of ['example.ch', 'ftp://example.ch', 'javascript:alert(1)', 'https://']) {
      const r = run(model({ website }));
      expect(r.isValid(), website).toBe(false);
      expect(r.getErrors('website').length).toBeGreaterThan(0);
    }
  });

  it('accepts an empty nextStepDate or a real StoreDate, rejects anything else', () => {
    expect(run(model({ nextStepDate: '' })).isValid()).toBe(true);
    expect(run(model({ nextStepDate: '20261215' })).isValid()).toBe(true);
    for (const nextStepDate of ['2026-12-15', '20261340', '2026121']) {
      expect(run(model({ nextStepDate })).getErrors('nextStepDate').length, nextStepDate).toBeGreaterThan(0);
    }
  });

  it('puts no length cap on the segment and stage selectors', () => {
    const r = run(model({ stage: 'trial', segment: 'kmu' }));
    expect(r.getErrors('stage')).toEqual([]);
    expect(r.getErrors('segment')).toEqual([]);
  });

  describe('milestones', () => {
    const ms = (over: object = {}) => [{ kind: 'website' as const, effortDays: 2, tenantId: '', dueDate: '', doneDate: '', ...over }];

    it('accepts none, and an estimated one with valid dates', () => {
      expect(run(model()).isValid()).toBe(true);
      expect(run(model({ milestones: ms({ effortDays: 0.5, dueDate: '20261231', doneDate: '20261201' }) })).isValid()).toBe(true);
    });

    it('rejects a negative effort, filed under the milestone', () => {
      const r = run(model({ milestones: ms({ effortDays: -1 }) }));
      expect(r.isValid()).toBe(false);
      expect(r.getErrors('milestone.website.effortDays').length).toBeGreaterThan(0);
    });

    it('rejects an invalid done date and due date', () => {
      const r = run(model({ milestones: ms({ doneDate: 'gestern', dueDate: '2026-13' }) }));
      expect(r.getErrors('milestone.website.doneDate').length).toBeGreaterThan(0);
      expect(r.getErrors('milestone.website.dueDate').length).toBeGreaterThan(0);
    });

    it('tolerates a legacy doc without milestones', () => {
      expect(run(model({ milestones: undefined })).isValid()).toBe(true);
    });
  });
});
