import { describe, expect, it, vi } from 'vitest';

import {
  createStreamRestartCoordinator,
  isStreamRestartMessage,
  STREAM_RESTART_THROTTLE_MS,
  type StreamRestartChannel,
  type StreamRestartMessage,
} from './firestore-tab-recovery';

/** Lets a finished restart's `finally` run, as it would between two real channel messages. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

/** Two tabs on one channel: what one posts, the other receives (never the sender itself). */
function makeTabs(now: () => number) {
  const a: StreamRestartChannel = { postMessage: (m) => b.onmessage?.({ data: m } as MessageEvent), onmessage: null };
  const b: StreamRestartChannel = { postMessage: (m) => a.onmessage?.({ data: m } as MessageEvent), onmessage: null };
  const restartA = vi.fn<(context: string) => Promise<void>>(async () => undefined);
  const restartB = vi.fn<(context: string) => Promise<void>>(async () => undefined);
  const tabA = createStreamRestartCoordinator({ channel: a, restart: restartA, now });
  const tabB = createStreamRestartCoordinator({ channel: b, restart: restartB, now });
  return { tabA, tabB, restartA, restartB, b };
}

describe('isStreamRestartMessage', () => {
  it('accepts a well-formed message and rejects anything else', () => {
    expect(isStreamRestartMessage({ type: 'restart-streams', context: 'x' })).toBe(true);
    expect(isStreamRestartMessage({ type: 'restart-streams' })).toBe(false);
    expect(isStreamRestartMessage({ type: 'other', context: 'x' })).toBe(false);
    expect(isStreamRestartMessage(null)).toBe(false);
    expect(isStreamRestartMessage('restart-streams')).toBe(false);
  });
});

describe('createStreamRestartCoordinator', () => {
  it('restarts the OTHER tab, never the requesting one', () => {
    const { tabA, restartA, restartB } = makeTabs(() => 0);

    expect(tabA.request('sharedDoc(users/u1)')).toBe(true);

    expect(restartB).toHaveBeenCalledWith('sharedDoc(users/u1)');
    expect(restartA).not.toHaveBeenCalled();
  });

  // One incident denies ~20 listeners at once, and each one reports it.
  it('sends one request per throttle window', async () => {
    let t = 1_000;
    const { tabA, restartB } = makeTabs(() => t);

    expect(tabA.request('a')).toBe(true);
    expect(tabA.request('b')).toBe(false);
    await settle();
    t += STREAM_RESTART_THROTTLE_MS - 1;
    expect(tabA.request('c')).toBe(false);
    t += 1;
    expect(tabA.request('d')).toBe(true);

    expect(restartB).toHaveBeenCalledTimes(2);
  });

  // Several secondary tabs may each ask the primary within seconds.
  it('runs at most one restart per throttle window on the receiving side', async () => {
    let t = 1_000;
    const { restartB, b } = makeTabs(() => t);
    const deliver = (m: StreamRestartMessage) => b.onmessage?.({ data: m } as MessageEvent);

    deliver({ type: 'restart-streams', context: 'one' });
    deliver({ type: 'restart-streams', context: 'two' });
    await settle();
    t += STREAM_RESTART_THROTTLE_MS;
    deliver({ type: 'restart-streams', context: 'three' });

    expect(restartB.mock.calls.map(([c]) => c)).toEqual(['one', 'three']);
  });

  it('ignores foreign messages on the channel', () => {
    const { restartB, b } = makeTabs(() => 0);

    b.onmessage?.({ data: { type: 'something-else' } } as MessageEvent);

    expect(restartB).not.toHaveBeenCalled();
  });

  it('survives a failing restart and allows the next one after the window', async () => {
    let t = 0;
    const channel: StreamRestartChannel = { postMessage: () => undefined, onmessage: null };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const restart = vi.fn(async () => { throw new Error('boom'); });
    createStreamRestartCoordinator({ channel, restart, now: () => t });

    channel.onmessage?.({ data: { type: 'restart-streams', context: 'x' } } as MessageEvent);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    t += STREAM_RESTART_THROTTLE_MS;
    channel.onmessage?.({ data: { type: 'restart-streams', context: 'y' } } as MessageEvent);

    expect(restart).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
