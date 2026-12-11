import { describe, expect, it } from 'vitest';

import { contactSourceKey, contactSourceOf } from './contact-source';
import type { SectionDoc } from './section-mapper';

describe('contactSourceOf', () => {
  const contact = (properties: Record<string, unknown>) => ({ type: 'contact', properties }) as unknown as SectionDoc;

  it('reads org and person keys of a contact section', () => {
    expect(contactSourceOf(contact({ orgKey: ' bkg ', personKey: 'bruno' }))).toEqual({ orgKey: 'bkg', personKey: 'bruno' });
    expect(contactSourceOf(contact({ orgKey: 'bkg', personKey: '' }))).toEqual({ orgKey: 'bkg', personKey: '' });
  });

  it('is undefined for other sections, a contact without keys and keys with a path separator', () => {
    expect(contactSourceOf(undefined)).toBeUndefined();
    expect(contactSourceOf({ type: 'people', properties: { orgKey: 'bkg' } } as unknown as SectionDoc)).toBeUndefined();
    expect(contactSourceOf(contact({ orgKey: '', personKey: '' }))).toBeUndefined();
    expect(contactSourceOf(contact({ orgKey: 'a/b', personKey: 'x/y' }))).toBeUndefined();
  });

  it('keys a source as orgKey|personKey', () => {
    expect(contactSourceKey({ orgKey: 'bkg', personKey: 'bruno' })).toBe('bkg|bruno');
  });
});
