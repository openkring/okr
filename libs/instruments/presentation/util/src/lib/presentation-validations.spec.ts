import { describe, expect, it } from 'vitest';

import { DESCRIPTION_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { PresentationItem, PresentationModel, PresentationStop } from '@okr/shared-models';

import { presentationItemValidations } from './presentation-item.validations';
import { presentationStopValidations } from './presentation-stop.validations';
import { presentationValidations } from './presentation.validations';
import { createItem, createPresentation, createStop } from './presentation.util';

function presentation(overrides: Partial<PresentationModel> = {}): PresentationModel {
  return Object.assign(createPresentation('t1'), { name: 'Jahresbericht' }, overrides);
}

function item(overrides: Partial<PresentationItem> = {}): PresentationItem {
  return { ...createItem('text', 0, 0, 0), ...overrides };
}

function stop(overrides: Partial<PresentationStop> = {}): PresentationStop {
  return { ...createStop('overview'), ...overrides };
}

describe('presentationValidations', () => {
  it('accepts a named presentation', () => {
    expect(presentationValidations(presentation(), 't1', '').isValid()).toBe(true);
  });

  it('requires a name', () => {
    const r = presentationValidations(presentation({ name: '' }), 't1', '');
    expect(r.getErrors('name').length).toBeGreaterThan(0);
  });

  it('caps the name at SHORT_NAME_LENGTH', () => {
    expect(presentationValidations(presentation({ name: 'x'.repeat(SHORT_NAME_LENGTH) }), 't1', '').isValid()).toBe(true);
    expect(presentationValidations(presentation({ name: 'x'.repeat(SHORT_NAME_LENGTH + 1) }), 't1', '').getErrors('name').length).toBeGreaterThan(0);
  });

  it('caps the description at DESCRIPTION_LENGTH', () => {
    const r = presentationValidations(presentation({ description: 'x'.repeat(DESCRIPTION_LENGTH + 1) }), 't1', '');
    expect(r.getErrors('description').length).toBeGreaterThan(0);
  });

  it('keeps defaultDwellMs within 1000…60000', () => {
    expect(presentationValidations(presentation({ defaultDwellMs: 1000 }), 't1', '').isValid()).toBe(true);
    expect(presentationValidations(presentation({ defaultDwellMs: 60000 }), 't1', '').isValid()).toBe(true);
    expect(presentationValidations(presentation({ defaultDwellMs: 999 }), 't1', '').getErrors('defaultDwellMs').length).toBeGreaterThan(0);
    expect(presentationValidations(presentation({ defaultDwellMs: 60001 }), 't1', '').getErrors('defaultDwellMs').length).toBeGreaterThan(0);
  });

  it('checks the flags are booleans', () => {
    const r = presentationValidations(presentation({ isPublished: undefined as unknown as boolean }), 't1', '');
    expect(r.getErrors('isPublished').length).toBeGreaterThan(0);
  });

  it('does not cap the picked background colour', () => {
    expect(presentationValidations(presentation({ background: '#123456' }), 't1', '').isValid()).toBe(true);
  });
});

describe('presentationItemValidations', () => {
  it('accepts a fresh item', () => {
    expect(presentationItemValidations(item()).isValid()).toBe(true);
  });

  it('caps the text at DESCRIPTION_LENGTH', () => {
    expect(presentationItemValidations(item({ text: 'x'.repeat(DESCRIPTION_LENGTH) })).isValid()).toBe(true);
    expect(presentationItemValidations(item({ text: 'x'.repeat(DESCRIPTION_LENGTH + 1) })).getErrors('text').length).toBeGreaterThan(0);
  });

  it('does not cap the generated refKey and url', () => {
    const long = 'x'.repeat(DESCRIPTION_LENGTH + 1);
    expect(presentationItemValidations(item({ kind: 'video', refKey: long, url: long })).isValid()).toBe(true);
  });

  it('rejects a missing text (legacy item without the field)', () => {
    const legacy = { ...item(), text: undefined } as unknown as PresentationItem;
    expect(presentationItemValidations(legacy).getErrors('text').length).toBeGreaterThan(0);
  });

  it('requires a number for the rotation', () => {
    const bad = { ...item(), rotation: 'x' } as unknown as PresentationItem;
    expect(presentationItemValidations(bad).getErrors('rotation').length).toBeGreaterThan(0);
  });
});

describe('presentationStopValidations', () => {
  it('accepts a fresh stop', () => {
    expect(presentationStopValidations(stop()).isValid()).toBe(true);
  });

  it('keeps durationMs within 0…5000', () => {
    expect(presentationStopValidations(stop({ durationMs: 0 })).isValid()).toBe(true);
    expect(presentationStopValidations(stop({ durationMs: 5000 })).isValid()).toBe(true);
    expect(presentationStopValidations(stop({ durationMs: 5001 })).getErrors('durationMs').length).toBeGreaterThan(0);
    expect(presentationStopValidations(stop({ durationMs: -1 })).getErrors('durationMs').length).toBeGreaterThan(0);
  });

  it('keeps dwellMs within 0…60000', () => {
    expect(presentationStopValidations(stop({ dwellMs: 60000 })).isValid()).toBe(true);
    expect(presentationStopValidations(stop({ dwellMs: 60001 })).getErrors('dwellMs').length).toBeGreaterThan(0);
  });

  it('caps the notes at DESCRIPTION_LENGTH', () => {
    expect(presentationStopValidations(stop({ notes: 'x'.repeat(DESCRIPTION_LENGTH + 1) })).getErrors('notes').length).toBeGreaterThan(0);
  });

  it('rejects an unknown transition', () => {
    const bad = stop({ transition: 'spin' as unknown as PresentationStop['transition'] });
    expect(presentationStopValidations(bad).getErrors('transition').length).toBeGreaterThan(0);
  });
});
