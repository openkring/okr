import { describe, expect, it } from 'vitest';
import { JournalBookModel } from '@okr/shared-models';
import {
  BookSettingsFormModel, bookSettingsOf, bookSettingsPatch, bookSettingsValidations, fillNoticePlaceholders, footprintValidations, htmlToPlainText, newFootprintFormModel, plainTextToHtml, NOTICE_PLACEHOLDERS,
} from './journal-forms.util';

describe('footprint validations', () => {
  const valid = { ...newFootprintFormModel(), title: 'Neko Harbour', date: '20270114', time: '09:00' };

  it('a new footprint names no planned stop (1.234)', () => {
    expect(newFootprintFormModel().plannedStopKey).toBe('');
  });

  it('a complete footprint is valid', () => {
    expect(footprintValidations(valid).isValid()).toBe(true);
  });

  it('the title is required', () => {
    expect(footprintValidations({ ...valid, title: '' }).hasErrors('title')).toBe(true);
  });

  it('the title is at most LONG_NAME_LENGTH characters', () => {
    expect(footprintValidations({ ...valid, title: 'x'.repeat(101) }).hasErrors('title')).toBe(true);
    expect(footprintValidations({ ...valid, title: 'x'.repeat(100) }).hasErrors('title')).toBe(false);
  });

  it('date and time may be empty but not malformed', () => {
    expect(footprintValidations({ ...valid, date: '', time: '' }).isValid()).toBe(true);
    expect(footprintValidations({ ...valid, date: '20271345' }).hasErrors('date')).toBe(true);
    expect(footprintValidations({ ...valid, time: '25:99' }).hasErrors('time')).toBe(true);
  });
});

describe('text and html', () => {
  it('plainTextToHtml makes paragraphs and line breaks and escapes markup', () => {
    expect(plainTextToHtml('Erster Absatz\nzweite Zeile\n\nZweiter <Absatz> & mehr'))
      .toBe('<p>Erster Absatz<br>zweite Zeile</p><p>Zweiter &lt;Absatz&gt; &amp; mehr</p>');
  });

  it('htmlToPlainText reverses plainTextToHtml', () => {
    const text = 'Erster Absatz\nzweite Zeile\n\nZweiter <Absatz> & mehr';
    expect(htmlToPlainText(plainTextToHtml(text))).toBe(text);
  });

  it('htmlToPlainText drops other tags', () => {
    expect(htmlToPlainText('<p><strong>fett</strong> und <em>kursiv</em></p>')).toBe('fett und kursiv');
  });
});

describe('book settings', () => {
  const journal = { title: 'Antarktis', subTitle: 'Mit dem Schiff' };
  const model = (over: Partial<BookSettingsFormModel> = {}): BookSettingsFormModel => ({ ...bookSettingsOf(new JournalBookModel(), journal), ...over });

  it('takes title and subtitle from the journal until the book has its own', () => {
    expect(bookSettingsOf(new JournalBookModel(), journal)).toMatchObject({ title: 'Antarktis', subTitle: 'Mit dem Schiff', coverImageKey: '', bleedMm: 3, pageMultiple: 4, cover: 'none' });
    expect(bookSettingsOf({ ...new JournalBookModel(), title: 'Buch', subTitle: '' }, journal)).toMatchObject({ title: 'Buch', subTitle: '' });
  });

  it('the defaults are valid', () => {
    expect(bookSettingsValidations(model()).isValid()).toBe(true);
  });

  it('bleed, page multiple and cover type are checked', () => {
    expect(bookSettingsValidations(model({ bleedMm: 11 })).hasErrors('bleedMm')).toBe(true);
    expect(bookSettingsValidations(model({ bleedMm: 2.5 })).hasErrors('bleedMm')).toBe(false);
    expect(bookSettingsValidations(model({ pageMultiple: 0 })).hasErrors('pageMultiple')).toBe(true);
    expect(bookSettingsValidations(model({ pageMultiple: 2.5 })).hasErrors('pageMultiple')).toBe(true);
    expect(bookSettingsValidations(model({ cover: 'spiral' as BookSettingsFormModel['cover'] })).hasErrors('cover')).toBe(true);
  });

  it('spine and wrap are checked only with a cover', () => {
    expect(bookSettingsValidations(model({ spineMm: 500 })).isValid()).toBe(true);
    expect(bookSettingsValidations(model({ cover: 'hardcover', spineMm: 500 })).hasErrors('spineMm')).toBe(true);
    expect(bookSettingsValidations(model({ cover: 'hardcover', spineMm: 12.5, wrapMm: 15 })).isValid()).toBe(true);
  });

  it('the patch writes title, subtitle, cover photo and print settings only', () => {
    const patch = bookSettingsPatch(model({ title: ' Buch ', cover: 'softcover', spineMm: 8, pageMultiple: 4 }));
    expect(Object.keys(patch).sort()).toEqual(['coverImageKey', 'print', 'subTitle', 'title']);
    expect(patch.title).toBe('Buch');
    expect(patch.print).toEqual({ bleedMm: 3, pageMultiple: 4, iccProfile: 'fogra39', cover: 'softcover', spineMm: 8, wrapMm: 0 });
  });
});

describe('fillNoticePlaceholders', () => {
  const values = { firstName: 'Anna', lastName: 'Muster', date: '14.01.2027', location: 'Lissabon' };

  it('fills every known placeholder, spaces inside the braces allowed', () => {
    expect(fillNoticePlaceholders('Hallo {{firstName}} {{ lastName }}, am {{date}} in {{location}}.', values))
      .toBe('Hallo Anna Muster, am 14.01.2027 in Lissabon.');
  });

  it('fills a placeholder that occurs twice', () => {
    expect(fillNoticePlaceholders('{{firstName}}! {{firstName}}?', values)).toBe('Anna! Anna?');
  });

  it('leaves unknown names and single braces as written', () => {
    expect(fillNoticePlaceholders('{{city}} {firstName} {{firstname}}', values)).toBe('{{city}} {firstName} {{firstname}}');
  });

  it('fills an empty value with nothing', () => {
    expect(fillNoticePlaceholders('in {{location}}.', { ...values, location: '' })).toBe('in .');
  });

  it('keeps a $ in a value literal', () => {
    expect(fillNoticePlaceholders('{{lastName}}', { ...values, lastName: '$&$1' })).toBe('$&$1');
  });

  it('lists the four placeholders', () => {
    expect([...NOTICE_PLACEHOLDERS]).toEqual(['firstName', 'lastName', 'date', 'location']);
  });
});
