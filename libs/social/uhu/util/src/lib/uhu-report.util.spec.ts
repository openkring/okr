import { describe, expect, it } from 'vitest';
import { UhuHelperModel, UhuLibraryEntryModel, UhuRatingModel, UhuRequestModel } from '@okr/shared-models';
import { describeReportTarget } from './uhu-report.util';

describe('describeReportTarget (final review item 5)', () => {
  it('shows a profile by its display name and intro', () => {
    const helper = Object.assign(new UhuHelperModel(), { displayName: 'Bruno K.', intro: 'Ich helfe beim Kalender.', isArchived: false });
    expect(describeReportTarget('helper', helper)).toEqual({ found: true, title: 'Bruno K.', text: 'Ich helfe beim Kalender.', stars: 0, isHidden: false });
  });

  it('shows a request by its title and description', () => {
    const request = Object.assign(new UhuRequestModel(), { title: 'Kalender', description: 'Wie lege ich eine Serie an?' });
    expect(describeReportTarget('request', request)).toEqual({ found: true, title: 'Kalender', text: 'Wie lege ich eine Serie an?', stars: 0, isHidden: false });
  });

  it('shows a rating by its stars, month and text', () => {
    const rating = Object.assign(new UhuRatingModel(), { stars: 2, text: 'Unfreundlich', month: '2026-11', isArchived: true });
    expect(describeReportTarget('rating', rating)).toEqual({ found: true, title: '11.2026', text: 'Unfreundlich', stars: 2, isHidden: true });
  });

  it('says so when the target is gone or unreadable', () => {
    expect(describeReportTarget('helper', undefined)).toEqual({ found: false, title: '', text: '', stars: 0, isHidden: false });
  });
});

describe('describeReportTarget for a library entry', () => {
  it('shows an entry by its title and summary', () => {
    const entry = Object.assign(new UhuLibraryEntryModel(), { title: 'Serie anlegen', summary: 'So geht es', state: 'published' });
    expect(describeReportTarget('entry', entry)).toEqual({ found: true, title: 'Serie anlegen', text: 'So geht es', stars: 0, isHidden: false });
  });
  it('marks a hidden entry', () => {
    const entry = Object.assign(new UhuLibraryEntryModel(), { title: 'X', summary: '', state: 'hidden' });
    expect(describeReportTarget('entry', entry).isHidden).toBe(true);
  });
});
