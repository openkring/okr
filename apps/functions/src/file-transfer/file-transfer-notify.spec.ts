import { describe, expect, it } from 'vitest';

import { DeliveryChannel, FileTransferModel } from '@okr/shared-models';

import { fileTransferCardContent, fileTransferEmail, mayPostCard, notificationLink, planNotifications, recipientsForSend } from './file-transfer-notify';

function transfer(): FileTransferModel {
  const t = new FileTransferModel('scs');
  t.okey = 't1';
  t.senderName = 'Anna Muster';
  t.message = 'Video vom Training';
  t.expiresAt = '2026-10-29T10:00:00.000Z';
  t.files = [
    { index: 0, name: 'a.mov', size: 10, contentType: 'video/quicktime', path: 'p0', uploaded: true },
    { index: 1, name: 'b.mov', size: 20, contentType: 'video/quicktime', path: 'p1', uploaded: true },
  ];
  return t;
}

describe('file-transfer-notify', () => {
  it('card carries sender, file count, link and the transfer key', () => {
    const link = 'https://app.seeclub.org/private/file-transfer/t1';
    const card = fileTransferCardContent(transfer(), link);
    expect(card.body).toContain('Anna Muster');
    expect(card.body).toContain('2 Dateien');
    expect(card.body).toContain(link);
    expect(card['org.okr.fileTransfer']).toEqual({ transferKey: 't1' });
  });

  it('card says «1 Datei» for a single file', () => {
    const t = transfer();
    t.files = t.files.slice(0, 1);
    expect(fileTransferCardContent(t, 'https://x').body).toContain('1 Datei');
  });

  it('email is du-form German with the link and an escaped message', () => {
    const t = transfer();
    t.message = '<b>hallo</b>';
    const mail = fileTransferEmail(t, 'https://app.seeclub.org/public/file-transfer/TOKEN', 'Seeclub');
    expect(mail.subject).toBe('Anna Muster hat dir Dateien geschickt');
    expect(mail.html).toContain('https://app.seeclub.org/public/file-transfer/TOKEN');
    expect(mail.html).toContain('&lt;b&gt;hallo&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>hallo</b>');
    expect(mail.html).toContain('29.10.2026');
  });

  it('a member is mailed the private page, an outside address its token link', () => {
    expect(notificationLink('https://app.seeclub.org', 't1', { link: 'member' }, 'TOKEN')).toBe('https://app.seeclub.org/private/file-transfer/t1');
    expect(notificationLink('https://app.seeclub.org', 't1', { link: 'token' }, 'TOKEN')).toBe('https://app.seeclub.org/public/file-transfer/TOKEN');
  });

  it('the member email asks for a sign-in, never for a password', () => {
    const member = fileTransferEmail(transfer(), 'https://app.seeclub.org/private/file-transfer/t1', 'Seeclub', true);
    expect(member.html).toContain('angemeldet');
    expect(member.html).not.toMatch(/passwort/i);
    const outside = fileTransferEmail(transfer(), 'https://app.seeclub.org/public/file-transfer/TOKEN', 'Seeclub');
    expect(outside.html).not.toContain('angemeldet');
  });

  describe('mayPostCard', () => {
    it('allows a joined sender in a postPolicy all (or legacy undefined) room', () => {
      expect(mayPostCard({ senderJoined: true, postPolicy: 'all', senderRoles: { registered: true } })).toBe(true);
      expect(mayPostCard({ senderJoined: true, postPolicy: undefined, senderRoles: { registered: true } })).toBe(true);
    });
    it('refuses a sender who is not joined', () => {
      expect(mayPostCard({ senderJoined: false, postPolicy: 'all', senderRoles: { admin: true } })).toBe(false);
    });
    it('refuses a postPolicy privileged room for a non-privileged sender (group admin does not count)', () => {
      expect(mayPostCard({ senderJoined: true, postPolicy: 'privileged', senderRoles: { registered: true, groupAdmin: true } })).toBe(false);
    });
    it('allows privileged and admin senders in a postPolicy privileged room', () => {
      expect(mayPostCard({ senderJoined: true, postPolicy: 'privileged', senderRoles: { privileged: true } })).toBe(true);
      expect(mayPostCard({ senderJoined: true, postPolicy: 'privileged', senderRoles: { admin: true } })).toBe(true);
    });
  });

  describe('recipients and notification plan', () => {
    const chatOnly = { personKey: 'p1', name: 'Beat', email: 'beat@example.ch', viaGroupKey: 'g1', channels: [DeliveryChannel.Chat] };
    const mailAndChat = { personKey: 'p2', name: 'Cla', email: 'cla@example.ch', viaGroupKey: 'g1', channels: [DeliveryChannel.Email, DeliveryChannel.Chat] };
    const channels = new Map([['p1', chatOnly.channels], ['p2', mailAndChat.channels]]);
    const emails = new Map([['p1', chatOnly.email], ['p2', mailAndChat.email]]);
    const logins = new Set(['p1', 'p2']);

    it('stored person recipients carry no email', () => {
      const recipients = recipientsForSend([chatOnly, mailAndChat], []);
      expect(recipients.map(r => [r.id, r.email])).toEqual([['p:p1', ''], ['p:p2', '']]);
    });

    it('an outside email equal to a mailed member stays its own recipient, but only one mail is planned', () => {
      const recipients = recipientsForSend([mailAndChat], ['Cla@Example.ch']);
      expect(recipients.map(r => r.id)).toEqual(['p:p2', 'e:cla@example.ch']);
      const plan = planNotifications(recipients, channels, emails, new Set(), logins);
      expect(plan.mails).toEqual([{ recipientId: 'p:p2', link: 'member', to: 'cla@example.ch', alsoReaches: ['e:cla@example.ch'] }]);
    });

    it('an outside email equal to a chat-only member stays separate and gets its own mail', () => {
      const recipients = recipientsForSend([chatOnly], ['beat@example.ch', 'x@example.ch']);
      expect(recipients.map(r => r.id)).toEqual(['p:p1', 'e:beat@example.ch', 'e:x@example.ch']);
      const plan = planNotifications(recipients, channels, emails, new Set(), logins);
      expect(plan.mails.map(m => [m.recipientId, m.link, m.to])).toEqual([
        ['e:beat@example.ch', 'token', 'beat@example.ch'], ['e:x@example.ch', 'token', 'x@example.ch'],
      ]);
      expect(plan.pushKeys).toEqual(['p1']);
    });

    it('a member covered by a card gets no push but still the email of their channel', () => {
      const recipients = recipientsForSend([chatOnly, mailAndChat], []);
      const plan = planNotifications(recipients, channels, emails, new Set(['p1', 'p2']), logins);
      expect(plan.pushKeys).toEqual([]);
      expect(plan.coveredIds).toEqual(['p:p1', 'p:p2']);
      expect(plan.mails.map(m => m.recipientId)).toEqual(['p:p2']);
    });

    it('an uncovered chat member is pushed; post only reaches nobody', () => {
      const postOnly = { personKey: 'p3', name: 'Dora', email: 'd@example.ch', channels: [DeliveryChannel.Post] };
      const recipients = recipientsForSend([mailAndChat, postOnly], []);
      const plan = planNotifications(recipients, new Map([['p2', mailAndChat.channels], ['p3', postOnly.channels]]),
        new Map([['p2', mailAndChat.email], ['p3', postOnly.email]]), new Set(), new Set(['p2', 'p3']));
      expect(plan.pushKeys).toEqual(['p2']);
      expect(plan.mails.map(m => m.recipientId)).toEqual(['p:p2']);
    });
    it('a member without a login is mailed their own token link, whatever their channels, and never pushed', () => {
      const recipients = recipientsForSend([chatOnly, mailAndChat], []);
      const plan = planNotifications(recipients, channels, emails, new Set(), new Set(['p2']));
      expect(plan.mails.map(m => [m.recipientId, m.link])).toEqual([['p:p1', 'token'], ['p:p2', 'member']]);
      expect(plan.pushKeys).toEqual(['p2']);
    });

    it('a member without a login and without an address is reached by nobody', () => {
      const plan = planNotifications(recipientsForSend([chatOnly], []), channels, new Map(), new Set(), new Set());
      expect(plan.mails).toEqual([]);
      expect(plan.pushKeys).toEqual([]);
    });

    it('an outside email equal to a member without a login rides on that member\'s token mail', () => {
      const recipients = recipientsForSend([chatOnly], ['beat@example.ch']);
      const plan = planNotifications(recipients, channels, emails, new Set(), new Set());
      expect(plan.mails).toEqual([{ recipientId: 'p:p1', link: 'token', to: 'beat@example.ch', alsoReaches: ['e:beat@example.ch'] }]);
    });
  });
});
