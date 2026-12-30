import { describe, expect, it } from 'vitest';

import { congratsVariant, fillCongratsText, templateFileFor } from './congrats-text.util';

const file = (filePath: string) => ({ filePath, fileName: '', fileType: 'text/html' });

describe('fillCongratsText', () => {
  it('greets by gender', () => {
    expect(fillCongratsText('{anrede} {vorname}', { firstName: 'Eva', gender: 'female' })).toBe('Liebe Eva');
    expect(fillCongratsText('{anrede} {vorname}', { firstName: 'Max', gender: 'male' })).toBe('Lieber Max');
    expect(fillCongratsText('{anrede} {vorname}, {vorname}', { firstName: 'Kim' })).toBe('Hallo Kim, Kim');
  });
  it('leaves a name with special characters as typed', () =>
    expect(fillCongratsText('{vorname}', { firstName: '$& {anrede} <b>' })).toBe('$& {anrede} <b>'));
  it('keeps unknown placeholders', () => expect(fillCongratsText('{name}', { firstName: 'Eva' })).toBe('{name}'));
});

describe('templateFileFor', () => {
  it('prefers the own drawing, then the one for everybody else', () => {
    const files = { female: file('f'), default: file('d') };
    expect(templateFileFor({ files }, 'female')?.filePath).toBe('f');
    expect(templateFileFor({ files }, 'male')?.filePath).toBe('d');
    expect(templateFileFor({ files }, undefined)?.filePath).toBe('d');
  });
  it('is undefined without a drawing', () => expect(templateFileFor({ files: { female: file('f') } }, 'male')).toBeUndefined());
  it('knows three variants', () => expect(['female', 'male', 'diverse', '', undefined].map(congratsVariant)).toEqual(['female', 'male', 'default', 'default', 'default']));
});
