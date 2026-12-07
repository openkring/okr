// Run: node --test scripts/la21staefa/import-members-csv.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { formatPhone, parseCsv, phoneId, samePostal, splitPlace, splitStreet, toEntries } from './import-members-csv.mjs';

test('formats Swiss phones as +41 nn nnn nnnn, keeps foreign ones', () => {
  assert.equal(formatPhone('079 123 45 67'), '+41 79 123 4567');
  assert.equal(formatPhone('044 555 12 34'), '+41 44 555 1234');
  assert.equal(formatPhone('+41 78 999 0000'), '+41 78 999 0000');
  assert.equal(formatPhone('+49 30 1234 5678'), '+49 30 1234 5678');
  assert.equal(formatPhone(''), '');
  assert.equal(phoneId('+41 79 123 4567'), phoneId('079 123 45 67'));
});

test('splits street and number, also without a space', () => {
  assert.deepEqual(splitStreet('Dorfstr. 73'), { streetName: 'Dorfstr.', streetNumber: '73' });
  assert.deepEqual(splitStreet('Seestr.13'), { streetName: 'Seestr.', streetNumber: '13' });
  assert.deepEqual(splitStreet('Bahnhofstrasse 26B'), { streetName: 'Bahnhofstrasse', streetNumber: '26B' });
  assert.deepEqual(splitStreet('Im Riet'), { streetName: 'Im Riet', streetNumber: '' });
});

test('fills the zip for a place given without one', () => {
  assert.deepEqual(splitPlace('8713 Uerikon'), { zipCode: '8713', city: 'Uerikon' });
  assert.deepEqual(splitPlace('Stäfa'), { zipCode: '8712', city: 'Stäfa' });
  assert.deepEqual(splitPlace('Uetikon a. S.'), { zipCode: '8707', city: 'Uetikon am See' });
});

test('treats spelling variants of one street as the same place', () => {
  const stored = { streetName: 'Musterstrasse', streetNumber: '12', zipCode: '8712' };
  assert.ok(samePostal(stored, { streetName: 'Muster', streetNumber: '12', zipCode: '8712' }));
  assert.ok(samePostal({ streetName: 'Beispielweg', streetNumber: '19B', zipCode: '8712' },
    { streetName: 'Beispilweg', streetNumber: '19b', zipCode: '8712' }));
  assert.ok(!samePostal(stored, { streetName: 'Muster', streetNumber: '13', zipCode: '8712' }));
  assert.ok(!samePostal({ streetName: 'Feldweg', streetNumber: '4', zipCode: '8712' }, { streetName: 'Feldweg', streetNumber: '2', zipCode: '8712' }));
});

test('folds a repeated row into one person; the member row wins', () => {
  const csv = [
    'Name,Vorname,Adresse,PLZ Gemeinde,E-Mail,2. E-Mail,Telefon,Mitglied,Paar/Familie,Eintritt',
    'Muster,Anna,Seestrasse 1,8712 Stäfa,anna@example.ch,,,TRUE,muster,2001',
    'Muster,Anna,,,anna@example.ch,,079 111 22 33,FALSE,,',
  ].join('\n');
  const entries = toEntries(parseCsv(csv));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].isMember, true);
  assert.equal(entries[0].pair, 'muster');
  assert.equal(entries[0].year, '2001');
  assert.equal(entries[0].phone, '+41 79 111 2233');
});
