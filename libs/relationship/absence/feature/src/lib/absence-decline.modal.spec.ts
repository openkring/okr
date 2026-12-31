// What the preview shows (no rendering).
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/shared-ui', () => ({ ChangeConfirmation: class {}, Header: class {} }));

import { I18nService } from '@okr/shared-i18n';
import { CalEventModel } from '@okr/shared-models';

import { DeclineItem, DeclinePlan } from '@okr/relationship-absence-util';

import { AbsenceDeclineModal } from './absence-decline.modal';

type Preview = { title: () => string; hasOpen: () => boolean; groups: () => { key: string; hint: string; rows: object[] }[] };

const item = (okey: string): DeclineItem => ({ event: { ...new CalEventModel('scs'), okey, name: `Name ${okey}`, startDate: '20270103' } });

describe('decline preview', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [
    { provide: ModalController, useValue: {} },
    { provide: I18nService, useValue: { translateAll: (keys: object) => Object.fromEntries(Object.keys(keys).map((key) =>
      [key, () => key === 'preview_title' ? '{count} events' : key])) } },
  ] }));

  function preview(groups: Partial<DeclinePlan>): Preview {
    const component = TestBed.runInInjectionContext(() => new AbsenceDeclineModal());
    Object.assign(component, { plan: signal({ open: [], locked: [], organising: [], ...groups }) });
    return component as unknown as Preview;
  }

  it.each<[string, DeclineItem[], string, boolean]>([
    ['none', [], 'preview_title_none', false],
    ['one', [item('a')], 'preview_title_one', true],
    ['many', [item('a'), item('b')], '2 events', true],
  ])('has a title for %s and offers «Ablehnen» only with open events', (_name, open, title, hasOpen) => {
    const shown = preview({ open, locked: [item('l')] });
    expect(shown.title()).toBe(title);
    expect(shown.hasOpen()).toBe(hasOpen);
  });

  it('lists only the groups with events, by name and date', () => {
    const groups = preview({ locked: [item('l')], organising: [item('o')] }).groups();
    expect(groups.map((g) => [g.key, g.hint])).toEqual([['locked', ''], ['organising', 'preview_organising_hint']]);
    expect(groups[0].rows).toEqual([{ okey: 'l', name: 'Name l', date: '03.01.2027' }]);
  });
});
