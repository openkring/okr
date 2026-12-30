import { describe, expect, it } from 'vitest';

import { CongratsTemplateModel } from '@okr/shared-models';

import { congratsTemplateValidations } from './congrats-template.validations';

const check = (o: Partial<CongratsTemplateModel>) =>
  congratsTemplateValidations({ ...new CongratsTemplateModel('t1'), senderName: 'Seeclub', title: '{anrede} {vorname}', ...o }, '', '');

describe('congratsTemplateValidations', () => {
  it('accepts a sender and a title', () => expect(check({}).getErrors()).toEqual({}));
  it.each([
    ['senderName', { senderName: '' }],
    ['title', { title: '' }],
    ['linkUrl', { linkUrl: 'www.example.com' }],
    ['text', { text: 'x'.repeat(5001) }],
  ])('refuses a wrong %s', (field, change) => expect(check(change).hasErrors(field)).toBe(true));
});
