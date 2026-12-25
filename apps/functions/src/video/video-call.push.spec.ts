import { describe, expect, it } from 'vitest';
import { missedPushPayload, ringPushData, ringPushKind } from './video-call.push';

describe('ringPushData', () => {
  it('is a video-call push with the call id, the call url and the app name in the title', () => {
    const data = ringPushData({ tenantId: 'scs', appName: 'SCS', callerName: 'Anna Alder', callId: 'abc' });
    expect(data).toEqual({
      type: 'video-call',
      tenantId: 'scs',
      callId: 'abc',
      title: 'SCS · 📹 Video-Anruf von Anna Alder',
      body: 'Eingehender Video-Anruf',
      url: '/call/abc',
    });
  });

  it('leaves the title unprefixed when the app name is unknown', () => {
    expect(ringPushData({ tenantId: 'scs', appName: '', callerName: 'Anna Alder', callId: 'abc' })['title']).toBe('📹 Video-Anruf von Anna Alder');
  });

  it('rings with high priority under the call tag', () => {
    expect(ringPushKind('abc')).toEqual({ priority: 'high', tag: 'call.abc' });
  });
});

describe('missedPushPayload', () => {
  it('is a video-call-missed push on the call tag without a badge field', () => {
    const p = missedPushPayload({ tenantId: 'scs', callerName: 'Anna Alder', callId: 'abc' });
    expect(p).toEqual({
      source: 'call',
      type: 'video-call-missed',
      tenantId: 'scs',
      title: 'Verpasster Video-Anruf von Anna Alder',
      body: 'Du hast einen Video-Anruf verpasst.',
      url: '/call/abc',
      channelId: 'call.abc',
    });
    expect(p).not.toHaveProperty('badgeTasks');
    expect(p).not.toHaveProperty('badgeAdd');
  });
});
