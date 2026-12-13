import { describe, expect, it } from 'vitest';

import { ARTICLE_BLOCK_TYPES, EDITOR_BLOCK_TYPES, MAIL_BLOCK_TYPES, SHARED_BLOCK_TYPES, type EventsBlock, type MailBlock, type RegistrationBlock } from './section.model';

describe('mail blocks', () => {
  it('the article blocks do not contain the events block', () => {
    expect(ARTICLE_BLOCK_TYPES).not.toContain('events');
  });
  it('the article blocks do not contain the Anmeldung block', () => {
    expect(ARTICLE_BLOCK_TYPES).not.toContain('registration');
  });
  it('the mail blocks are the article blocks plus events and Anmeldung', () => {
    expect([...MAIL_BLOCK_TYPES]).toEqual([...SHARED_BLOCK_TYPES, 'events', 'registration']);
    expect([...ARTICLE_BLOCK_TYPES]).toEqual([...SHARED_BLOCK_TYPES, 'before-after']);
  });
  it('the editor knows every type once, the article ones first (the block library offers before-after)', () => {
    expect([...EDITOR_BLOCK_TYPES]).toEqual([...SHARED_BLOCK_TYPES, 'before-after', 'events', 'registration']);
  });
  it('an Anmeldung block is a mail block', () => {
    const block: RegistrationBlock = { id: 'r1', type: 'registration', caleventKey: 'ev1' };
    const asMail: MailBlock = block;
    expect(asMail.type).toBe('registration');
  });
  it('an events block is a mail block', () => {
    const block: EventsBlock = { id: 'e1', type: 'events', calendarKey: 'c1', maxEvents: 5 };
    const asMail: MailBlock = block;
    expect(asMail.type).toBe('events');
  });
});
