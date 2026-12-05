import { describe, expect, it } from 'vitest';

import { commentRecipients, isCountableListingComment } from './comment-trigger';
import { emailRelayBlocked, inquiryMismatch } from './inquiry-trigger';
import { isOwnItemOf, itemFollowUp, listingNoticeKind, matchNoticeText, subscriberNoticeText, submittedNoticeBody } from './listing-triggers';
import { decisionMailContent, decisionSubject, inquiryMailContent, inquirySubject, inquiryCopySubject, listingUrl, redactAddresses, rejectedText, subjectLine } from './mail';
import { listingKeyFromParent, personDisplayName, shortText, UNKNOWN_WRITER } from './shared';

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

describe('itemFollowUp', () => {
  it('deletes the own item with its listing', () => {
    expect(itemFollowUp('L1', { resourceKey: 'L1' }, undefined)).toBe('delete');
  });
  it('archives the own item when the listing is archived', () => {
    expect(itemFollowUp('L1', { resourceKey: 'L1', isArchived: false }, { resourceKey: 'L1', isArchived: true })).toBe('archive');
  });
  it('never touches a linked club resource', () => {
    expect(itemFollowUp('L1', { resourceKey: 'rBoat' }, undefined)).toBeUndefined();
    expect(itemFollowUp('L1', { resourceKey: 'rBoat', isArchived: false }, { resourceKey: 'rBoat', isArchived: true })).toBeUndefined();
  });
  it('does nothing on an edit without an archive change', () => {
    expect(itemFollowUp('L1', { resourceKey: 'L1', title: 'a' }, { resourceKey: 'L1', title: 'b' })).toBeUndefined();
    expect(itemFollowUp('L1', { resourceKey: 'L1', isArchived: true }, { resourceKey: 'L1', isArchived: true })).toBeUndefined();
  });
  it('does nothing for a legacy listing without an item', () => {
    expect(itemFollowUp('L1', {}, undefined)).toBeUndefined();
    expect(itemFollowUp('L1', { isArchived: false }, { isArchived: true })).toBeUndefined();
  });
});

describe('isOwnItemOf', () => {
  it('accepts a marketplace item in the listing tenants', () => {
    expect(isOwnItemOf({ type: 'marketplace', tenants: ['scs'] }, ['scs'])).toBe(true);
  });
  it('refuses a club resource whose id a listing borrowed', () => {
    expect(isOwnItemOf({ type: 'rboat', tenants: ['scs'] }, ['scs'])).toBe(false);
  });
  it('refuses an item of another tenant and a missing item', () => {
    expect(isOwnItemOf({ type: 'marketplace', tenants: ['kring'] }, ['scs'])).toBe(false);
    expect(isOwnItemOf(undefined, ['scs'])).toBe(false);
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

describe('isCountableListingComment (ruling F14)', () => {
  const live = { tenants: ['scs'], state: 'open' as const, isArchived: false };
  it('counts a comment of the listing tenant on an open or reserved listing', () => {
    expect(isCountableListingComment(['scs'], live)).toBe(true);
    expect(isCountableListingComment(['scs'], { ...live, state: 'reserved' })).toBe(true);
  });
  it('refuses a comment of another tenant or without tenants', () => {
    expect(isCountableListingComment(['kwa'], live)).toBe(false);
    expect(isCountableListingComment(undefined, live)).toBe(false);
  });
  it('refuses a comment whose tenants are not exactly the listing tenants (ruling F15)', () => {
    const shared = { ...live, tenants: ['scs', 'kwa'] };
    expect(isCountableListingComment(['scs', 'kwa'], shared)).toBe(true);
    expect(isCountableListingComment(['scs'], shared)).toBe(false);
    expect(isCountableListingComment(['scs', 'kwa'], live)).toBe(false);
  });
  it('refuses closed, draft, submitted and archived listings', () => {
    for (const state of ['closed', 'draft', 'submitted'] as const) expect(isCountableListingComment(['scs'], { ...live, state })).toBe(false);
    expect(isCountableListingComment(['scs'], { ...live, isArchived: true })).toBe(false);
  });
});

describe('personDisplayName (ruling F14)', () => {
  it('reads the name from the person doc of the tenant', () => {
    expect(personDisplayName({ firstName: 'Eva', lastName: 'Muster', tenants: ['scs'] }, 'scs')).toBe('Eva Muster');
  });
  it('falls back to the neutral word for a missing, foreign or nameless person', () => {
    expect(personDisplayName(undefined, 'scs')).toBe(UNKNOWN_WRITER);
    expect(personDisplayName({ firstName: 'Eva', tenants: ['kwa'] }, 'scs')).toBe(UNKNOWN_WRITER);
    expect(personDisplayName({ tenants: ['scs'] }, 'scs')).toBe(UNKNOWN_WRITER);
  });
});

describe('inquiryMismatch (ruling F14)', () => {
  const listing = { tenants: ['scs'], authorKey: 'A', boardKey: 'b1', state: 'open' as const, isArchived: false };
  const inquiry = { tenants: ['scs'], listingAuthorKey: 'A', boardKey: 'b1', senderKey: 'S' };
  it('relays an inquiry that matches its listing', () => expect(inquiryMismatch(inquiry, listing)).toBeUndefined());
  it('aborts on a forged author, board, tenant or sender', () => {
    expect(inquiryMismatch({ ...inquiry, listingAuthorKey: 'X' }, listing)).toBe('author differs');
    expect(inquiryMismatch({ ...inquiry, boardKey: 'b2' }, listing)).toBe('board differs');
    expect(inquiryMismatch({ ...inquiry, tenants: ['kwa'] }, listing)).toBe('tenant differs');
    expect(inquiryMismatch({ ...inquiry, senderKey: 'A' }, listing)).toBe('sender invalid');
    expect(inquiryMismatch({ ...inquiry, senderKey: '' }, listing)).toBe('sender invalid');
  });
  it('aborts when the listing is missing, not open or archived', () => {
    expect(inquiryMismatch(inquiry, undefined)).toBe('listing not found');
    expect(inquiryMismatch(inquiry, { ...listing, state: 'reserved' })).toBe('listing not open');
    expect(inquiryMismatch(inquiry, { ...listing, isArchived: true })).toBe('listing not open');
  });
});

describe('emailRelayBlocked (§8.2)', () => {
  it('relays on a direct board, a missing field taking the model default', () => {
    expect(emailRelayBlocked({ contactMode: 'direct', allowEmailContact: true })).toBeUndefined();
    expect(emailRelayBlocked({})).toBeUndefined();
  });
  it('never relays when the board forbids e-mail, is not direct, or is missing', () => {
    expect(emailRelayBlocked({ contactMode: 'direct', allowEmailContact: false })).toBe('board does not allow e-mail contact');
    expect(emailRelayBlocked({ contactMode: 'brokered' })).toBe('board not in direct contact mode');
    expect(emailRelayBlocked(undefined)).toBe('board not found');
  });
});

describe('subjectLine', () => {
  it('folds CR/LF into one trimmed header line', () => {
    expect(subjectLine('  a\r\nBcc: x@y.ch\nb  ')).toBe('a Bcc: x@y.ch b');
    expect(subjectLine('plain')).toBe('plain');
  });
  it('is applied by every marketplace subject builder', () => {
    expect(inquirySubject('Ski\r\nff ')).toBe('Anfrage zu deinem Inserat «Ski ff»');
    expect(inquiryCopySubject('Max\nBcc: x@y.ch')).toBe('Deine Nachricht an Max Bcc: x@y.ch');
    expect(decisionSubject(true)).toBe('Inserat freigegeben');
    expect(decisionSubject(false)).toBe('Inserat zurückgeschickt');
  });
});

describe('submittedNoticeBody', () => {
  it('prefixes the server-read author name', () => {
    expect(submittedNoticeBody('Eva Muster', 'Velo')).toBe('Eva Muster: Velo');
  });
  it('shows the title alone for an unknown author', () => {
    expect(submittedNoticeBody(UNKNOWN_WRITER, 'Velo')).toBe('Velo');
    expect(submittedNoticeBody('', 'Velo')).toBe('Velo');
  });
});

describe('new-listing notices (phase B, push only)', () => {
  it('tells a request author about a matching offer', () => {
    expect(matchNoticeText('Empacher Skiff', 'Skiff-Börse')).toEqual({ title: 'Passt zu deinem Gesuch', body: '«Empacher Skiff» auf Skiff-Börse' });
  });
  it('names offers and requests for subscribers', () => {
    expect(subscriberNoticeText('offer', 'Empacher Skiff', 'Skiff-Börse')).toEqual({ title: 'Neues Angebot auf Skiff-Börse', body: 'Empacher Skiff' });
    expect(subscriberNoticeText('request', 'Suche Skiff', 'Skiff-Börse')).toEqual({ title: 'Neues Gesuch auf Skiff-Börse', body: 'Suche Skiff' });
  });
});
