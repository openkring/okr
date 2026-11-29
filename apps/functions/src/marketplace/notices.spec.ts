import { describe, expect, it } from 'vitest';

import { commentRecipients } from './comment-trigger';
import { listingNoticeKind } from './listing-triggers';
import { decisionMailContent, inquiryMailContent, inquirySubject, inquiryCopySubject, listingUrl, redactAddresses, rejectedText } from './mail';
import { listingKeyFromParent, shortText } from './shared';

describe('listingNoticeKind', () => {
  it('tells the board admins when a listing is submitted', () => {
    expect(listingNoticeKind({ state: 'draft' }, { state: 'submitted' })).toBe('submitted');
    expect(listingNoticeKind(undefined, { state: 'submitted' })).toBe('submitted');
  });
  it('tells the author of an approval and a rejection', () => {
    expect(listingNoticeKind({ state: 'submitted' }, { state: 'open' })).toBe('approved');
    expect(listingNoticeKind({ state: 'submitted' }, { state: 'draft' })).toBe('rejected');
  });
  it('is silent on edits, other transitions, deletes and archived listings', () => {
    expect(listingNoticeKind({ state: 'submitted' }, { state: 'submitted' })).toBeUndefined();
    expect(listingNoticeKind({ state: 'draft' }, { state: 'open' })).toBeUndefined();
    expect(listingNoticeKind({ state: 'open' }, { state: 'closed' })).toBeUndefined();
    expect(listingNoticeKind({ state: 'submitted' }, undefined)).toBeUndefined();
    expect(listingNoticeKind({ state: 'draft' }, { state: 'submitted', isArchived: true })).toBeUndefined();
  });
});

describe('commentRecipients', () => {
  it('tells the author and the earlier commenters, never the writer', () => {
    expect(commentRecipients('A', 'C', ['B', 'C', 'B', 'A', ''])).toEqual({ author: ['A'], commenters: ['B'] });
  });
  it('does not tell the author of their own comment', () => {
    expect(commentRecipients('A', 'A', ['B'])).toEqual({ author: [], commenters: ['B'] });
  });
});

describe('listingKeyFromParent', () => {
  it('reads listing.<okey> only', () => {
    expect(listingKeyFromParent('listing.L1')).toBe('L1');
    expect(listingKeyFromParent('listing.')).toBeUndefined();
    expect(listingKeyFromParent('calevent.E1')).toBeUndefined();
    expect(listingKeyFromParent(undefined)).toBeUndefined();
  });
});

describe('shortText', () => {
  it('collapses white space and cuts long texts', () => {
    expect(shortText(' a \n b ')).toBe('a b');
    expect(shortText('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`);
  });
});

describe('marketplace mails', () => {
  const params = { title: 'Skiff <b>', senderName: 'Eva & Co', authorName: 'Max', message: 'Hallo\n<script>x</script>', url: 'https://app.seeclub.org/private/marketplace/b1/L1' };

  it('escapes every user text and keeps line breaks', () => {
    const html = inquiryMailContent(params);
    expect(html).toContain('Eva &amp; Co');
    expect(html).toContain('«Skiff &lt;b&gt;»');
    expect(html).toContain('Hallo<br>&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('href="https://app.seeclub.org/private/marketplace/b1/L1"');
  });
  it('has the subjects of the spec', () => {
    expect(inquirySubject('Skiff')).toBe('Anfrage zu deinem Inserat «Skiff»');
    expect(inquiryCopySubject('Max')).toBe('Deine Nachricht an Max');
  });
  it('links to the listing on the public app host', () => {
    expect(listingUrl('app.seeclub.org', 'b1', 'L1')).toBe('https://app.seeclub.org/private/marketplace/b1/L1');
  });
  it('sends the author of a rejection to the board admins (ruling F10)', () => {
    expect(rejectedText('Skiff')).toContain('Frag sie, wenn etwas unklar ist.');
    expect(decisionMailContent(false, 'Skiff <i>', 'https://x/y')).toContain('«Skiff &lt;i&gt;»');
  });
  it('never logs an address', () => {
    expect(redactAddresses('Mailtrap API error 422: invalid to eva@example.com, "max@x.ch"')).toBe('Mailtrap API error 422: invalid to <address>, "<address>"');
  });
});
