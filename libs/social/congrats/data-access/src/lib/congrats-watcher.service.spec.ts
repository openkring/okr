import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_STORE_MIN } from '@okr/shared-data-access';
import { CongratsModel } from '@okr/shared-models';

import { CongratsWatcher } from './congrats-watcher.service';
import { CongratsService } from './congrats.service';

const card = (okey: string, date: string): CongratsModel => Object.assign(new CongratsModel('t1'), { okey, date, delivered: true });

describe('CongratsWatcher', () => {
  const user = signal<unknown>(undefined);
  let claims: Record<string, unknown>;
  let cards$: Subject<CongratsModel[]>;
  const service = { received: vi.fn(), markSeen: vi.fn() };
  const show = vi.fn();
  const settle = async () => { TestBed.tick(); await new Promise(resolve => setTimeout(resolve, 5)); };

  beforeEach(() => {
    vi.clearAllMocks();
    claims = {};
    cards$ = new Subject();
    service.received.mockReturnValue(cards$);
    service.markSeen.mockResolvedValue(undefined);
    show.mockResolvedValue(true);
    user.set({ personKey: 'p1', roles: { registered: true } });
    TestBed.configureTestingModule({
      providers: [
        { provide: APP_STORE_MIN, useValue: { tenantId: signal('t1'), currentUser: user, fbUser: () => ({ getIdTokenResult: async () => ({ claims }) }) } },
        { provide: CongratsService, useValue: service },
      ],
    });
    TestBed.inject(CongratsWatcher).start(async () => ({ showCongrats: show }));
  });

  it('shows every waiting card once, the oldest first', async () => {
    await settle();
    cards$.next([card('b', '20270102'), card('a', '20270101')]);
    await settle();
    cards$.next([card('b', '20270102'), card('a', '20270101')]); // the echo of markSeen
    await settle();
    expect(show.mock.calls.map(([, c]) => c.okey)).toEqual(['a', 'b']);
    expect(service.markSeen.mock.calls).toEqual([['a'], ['b']]);
  });

  it('leaves a card of another app for that app', async () => {
    await settle();
    cards$.next([Object.assign(card('a', '20270101'), { tenants: ['t2'] }), card('b', '20270102')]);
    await settle();
    expect(show.mock.calls.map(([, c]) => c.okey)).toEqual(['b']);
    expect(service.markSeen.mock.calls).toEqual([['b']]);
  });

  it('does not mark a card that was not on screen', async () => {
    show.mockResolvedValue(false);
    await settle();
    cards$.next([card('a', '20270101')]);
    await settle();
    expect(show).toHaveBeenCalledTimes(1);
    expect(service.markSeen).not.toHaveBeenCalled();
  });

  it('stays quiet in an impersonation session', async () => {
    claims = { impersonatedBy: 'admin' };
    await settle();
    expect(service.received).not.toHaveBeenCalled();
  });

  it('stays quiet on a kiosk and without a person', async () => {
    user.set({ personKey: 'p1', roles: { kiosk: true } });
    await settle();
    user.set({ personKey: '', roles: { registered: true } });
    await settle();
    expect(service.received).not.toHaveBeenCalled();
  });
});
