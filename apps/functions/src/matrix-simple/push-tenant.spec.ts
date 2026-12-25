import { describe, expect, it } from 'vitest';
import { chatTitle, isPortalPusherAppId, withPortalChatExtras } from './push';

describe('chatTitle', () => {
  it('names the tenant, the sender and the room', () =>
    expect(chatTitle('Seeclub Stäfa', 'Anna', 'Breitensport')).toBe('Seeclub Stäfa · Anna in Breitensport'));
  it('has no room in a direct message', () => expect(chatTitle('Seeclub Stäfa', 'Anna', '')).toBe('Seeclub Stäfa · Anna'));
  it('stays without prefix when the tenant has no name', () => expect(chatTitle('', 'Anna', '')).toBe('Anna'));
  it('is capped at 200 characters', () => expect(chatTitle('A', 'x'.repeat(300), '')).toHaveLength(200));
});

describe('isPortalPusherAppId', () => {
  it('accepts a per-tenant app id', () => expect(isPortalPusherAppId('bkaiser.scs.chat.bkg')).toBe(true));
  it('rejects the shared id', () => expect(isPortalPusherAppId('bkaiser.scs.chat')).toBe(false));
  it('rejects a missing id', () => expect(isPortalPusherAppId(undefined)).toBe(false));
});

describe('withPortalChatExtras', () => {
  const message = { token: 't', data: { type: 'chat' }, apns: { headers: {}, payload: { aps: { sound: 'default' } } } };
  const names = { senderName: 'Anna', roomName: 'Breitensport', tenantName: 'Seeclub Stäfa' };

  it('lets the extension change a portal push', () => {
    const out = withPortalChatExtras(message, 'bkaiser.scs.chat.scs', names);
    expect(out.data).toEqual({ type: 'chat', ...names });
    expect(out.apns.payload.aps).toEqual({ sound: 'default', mutableContent: true });
  });
  it('leaves out empty names', () => {
    const out = withPortalChatExtras(message, 'bkaiser.scs.chat.scs', { senderName: 'Anna', roomName: '', tenantName: '' });
    expect(out.data).toEqual({ type: 'chat', senderName: 'Anna' });
  });
  it('does not touch a tenant app push', () => expect(withPortalChatExtras(message, 'bkaiser.scs.chat', names)).toBe(message));
});
