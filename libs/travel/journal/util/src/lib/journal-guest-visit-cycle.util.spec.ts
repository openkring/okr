import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GuestVisitChanges, GuestVisitCycle, GuestVisitView } from './journal-guest-visit-cycle.util';

const START = Date.parse('2027-01-10T08:00:00Z');
const MINUTE = 60_000;

/** A view with one photo whose address lasts `hours`; its mark names the version, so a test sees which view was reported. */
const viewOf = (version: string, hours = 100): GuestVisitView => {
  const url = `https://img.test/a.jpg?expires=${(Date.now() + hours * 60 * MINUTE) / 1000}`;
  return { footprints: [{ key: 'f1', mark: version, title: 'Ushuaia', date: '20270108', time: '', sections: [{ photos: [{ key: 'a', url, thumb: url }] }] }] };
};
const changesOf = (key: string): GuestVisitChanges => ({ new: [key], changed: [] });
const settled = () => vi.advanceTimersByTimeAsync(0);

interface Deferred<T> { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup() {
  const page = {
    view: undefined as GuestVisitView | undefined,
    /** a footprint is open, or the album would change */
    busy: false,
    load: vi.fn(() => Promise.resolve(viewOf('v2'))),
    send: vi.fn((_action: 'visit' | 'open', _key?: string, _marks?: Record<string, string>) => Promise.resolve(changesOf('f1'))),
  };
  const cycle = new GuestVisitCycle({
    load: () => page.load(), shown: () => page.view, show: (view) => { page.view = view; }, disturbs: () => page.busy,
    send: (action, key, marks) => page.send(action, key, marks),
  });
  /** The page was loaded and its first visit reported; the calls until then are forgotten. */
  const opened = async () => {
    page.view = viewOf('v1');
    cycle.begin(true);
    await settled();
    page.send.mockClear();
  };
  const away = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);
  const visits = () => page.send.mock.calls.filter(([action]) => action === 'visit').map(([, , marks]) => marks);
  return { page, cycle, opened, away, visits };
}

beforeEach(() => { vi.useFakeTimers({ now: START }); });
afterEach(() => { vi.useRealTimers(); });

describe('GuestVisitCycle: the first visit', () => {
  it('reports the marks of the view that was just loaded, without loading again', async () => {
    const { page, cycle, visits } = setup();
    page.view = viewOf('v1');
    expect(cycle.begun()).toBe(false);
    cycle.begin(true);
    expect(cycle.begun()).toBe(true);
    await settled();
    expect(page.load).not.toHaveBeenCalled();
    expect(visits()).toEqual([{ f1: 'v1' }]);
    expect(cycle.changes()).toEqual(changesOf('f1'));
  });

  it('loads again first in a tab that was opened in the background', async () => {
    const { page, cycle, visits } = setup();
    page.view = viewOf('v1');
    cycle.begin(false);
    await settled();
    expect(visits()).toEqual([{ f1: 'v2' }]);
  });

  it.each([['begin', false], ['resume', false], ['begin', true], ['resume', true]] as const)(
    'reports once when a tab opened in the background is seen (%s) and a second event follows; offline: %s', async (first, offline) => {
      const { page, cycle, visits } = setup();
      page.view = viewOf('v1');
      if (offline) page.load.mockRejectedValue(new Error('offline'));
      if (first === 'begin') cycle.begin(false);
      else cycle.resume();
      cycle.resume();
      await settled();
      expect(visits()).toEqual([offline ? undefined : { f1: 'v2' }]);
    },
  );

  it('happens once', async () => {
    const { page, cycle, visits } = setup();
    page.view = viewOf('v1');
    cycle.begin(true);
    cycle.begin(false);
    await settled();
    expect(visits()).toHaveLength(1);
  });
});

describe('GuestVisitCycle: the page is visible again', () => {
  it('after 5 minutes: nothing', async () => {
    const { page, cycle, opened, away } = setup();
    await opened();
    away(5);
    cycle.resume();
    await settled();
    expect(page.load).not.toHaveBeenCalled();
    expect(page.send).not.toHaveBeenCalled();
  });

  it('after 5 minutes with expired addresses: a new view, no visit', async () => {
    const { page, cycle, opened, away } = setup();
    await opened();
    page.view = viewOf('v1', 0.1);
    away(5);
    cycle.resume();
    await settled();
    expect(page.load).toHaveBeenCalledTimes(1);
    expect(page.view.footprints[0].mark).toBe('v2');
    expect(page.send).not.toHaveBeenCalled();
  });

  it('after 2 hours on the overview: one visit with the marks of a fresh view', async () => {
    const { cycle, opened, away, visits } = setup();
    await opened();
    away(120);
    cycle.resume();
    await settled();
    expect(visits()).toEqual([{ f1: 'v2' }]);
  });

  it('after 2 hours with an open footprint: a visit without marks and without loading, the marks when it is closed', async () => {
    const { page, cycle, opened, away, visits } = setup();
    await opened();
    page.busy = true;
    away(120);
    cycle.resume();
    await settled();
    expect(page.load).not.toHaveBeenCalled();
    expect(visits()).toEqual([undefined]);
    cycle.catchUp(); // the next footprint
    await settled();
    expect(visits()).toHaveLength(1);
    page.busy = false;
    cycle.catchUp();
    cycle.catchUp();
    await settled();
    expect(visits()).toEqual([undefined, { f1: 'v2' }]);
    cycle.catchUp();
    await settled();
    expect(visits()).toHaveLength(2);
  });

  it('after 2 hours with an open album whose photos would move: the album stays, the marks follow when it is closed', async () => {
    const { page, away, visits } = setup();
    let albumOpen = true;
    const cycle = new GuestVisitCycle({
      load: () => page.load(), shown: () => page.view, show: (view) => { page.view = view; }, send: (action, key, marks) => page.send(action, key, marks),
      disturbs: (view) => albumOpen && view.footprints[0].mark !== page.view?.footprints[0].mark,
    });
    page.view = viewOf('v1');
    cycle.begin(true);
    await settled();
    page.send.mockClear();
    away(120);
    cycle.resume();
    await settled();
    expect(page.load).toHaveBeenCalledTimes(1);
    expect(page.view?.footprints[0].mark).toBe('v1');
    expect(visits()).toEqual([undefined]);
    albumOpen = false;
    cycle.catchUp();
    await settled();
    expect(visits()).toEqual([undefined, { f1: 'v2' }]);
  });

  it('failed reload: a visit without marks, the old view and the badges stay, the marks follow later', async () => {
    const { page, cycle, opened, away, visits } = setup();
    await opened();
    page.load.mockRejectedValueOnce(new Error('offline'));
    page.send.mockResolvedValueOnce({ new: [], changed: [] });
    away(120);
    cycle.resume();
    await settled();
    expect(visits()).toEqual([undefined]);
    expect(page.view?.footprints[0].mark).toBe('v1');
    expect(cycle.changes()).toEqual(changesOf('f1'));
    away(1);
    cycle.resume();
    await settled();
    expect(visits()).toEqual([undefined, { f1: 'v2' }]);
  });

  it('revoked link: view and badges stay, no error', async () => {
    const { page, cycle, opened, away, visits } = setup();
    await opened();
    page.load.mockRejectedValue(new Error('permission-denied'));
    page.send.mockRejectedValue(new Error('permission-denied'));
    away(120);
    cycle.resume();
    await settled();
    expect(visits()).toEqual([undefined]);
    expect(page.view?.footprints[0].mark).toBe('v1');
    expect(cycle.changes()).toEqual(changesOf('f1'));
  });

  it('several events at once: one request and one visit', async () => {
    const { page, cycle, opened, away, visits } = setup();
    await opened();
    page.view = viewOf('v1', 1);
    away(120);
    cycle.resume();
    cycle.resume();
    cycle.catchUp();
    await settled();
    expect(page.load).toHaveBeenCalledTimes(1);
    expect(visits()).toEqual([{ f1: 'v2' }]);
  });

  it('several events at once and a failed reload: one visit', async () => {
    const { page, cycle, opened, away, visits } = setup();
    await opened();
    page.load.mockRejectedValueOnce(new Error('offline'));
    away(120);
    cycle.resume();
    cycle.resume();
    await settled();
    expect(page.load).toHaveBeenCalledTimes(1);
    expect(visits()).toEqual([undefined]);
  });

  it('a new visit while owed marks are being made up for: one visit with marks', async () => {
    const { page, cycle, opened, away, visits } = setup();
    await opened();
    page.busy = true;
    away(120);
    cycle.resume();
    await settled();
    page.send.mockClear();
    page.busy = false;
    away(40);
    cycle.catchUp();
    cycle.resume();
    await settled();
    expect(page.load).toHaveBeenCalledTimes(1);
    expect(visits()).toEqual([{ f1: 'v2' }]);
  });

  it('does not share a request that has been waiting since before the device slept, nor report its view', async () => {
    const { page, cycle, opened, away, visits } = setup();
    await opened();
    page.view = viewOf('v1', 0.1);
    const old = deferred<GuestVisitView>();
    page.load.mockReturnValueOnce(old.promise);
    away(5);
    cycle.resume();
    away(120);
    cycle.resume();
    old.resolve(viewOf('stale'));
    await settled();
    expect(page.load).toHaveBeenCalledTimes(2);
    expect(visits()).toEqual([{ f1: 'v2' }]);
    expect(page.view.footprints[0].mark).toBe('v2');
  });
});

describe('GuestVisitCycle: a reload that ends late', () => {
  it('reports no visit without marks when the marks went out meanwhile', async () => {
    const { page, cycle, opened, away, visits } = setup();
    await opened();
    const old = deferred<GuestVisitView>();
    page.load.mockReturnValueOnce(old.promise);
    away(120);
    cycle.resume();
    away(120);
    cycle.resume();
    await settled();
    expect(visits()).toEqual([{ f1: 'v2' }]);
    old.reject(new Error('offline'));
    await settled();
    expect(visits()).toEqual([{ f1: 'v2' }]);
  });
});

describe('GuestVisitCycle: order of the answers', () => {
  it('the answer to the later visit wins', async () => {
    const { page, cycle, opened, away } = setup();
    await opened();
    const [first, second] = [deferred<GuestVisitChanges>(), deferred<GuestVisitChanges>()];
    page.send.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    away(120);
    cycle.resume();
    await settled();
    away(120);
    cycle.resume();
    await settled();
    second.resolve(changesOf('later'));
    await settled();
    first.resolve(changesOf('earlier'));
    await settled();
    expect(cycle.changes()).toEqual(changesOf('later'));
  });

  it('an opened footprint changes no badges and sends no marks', async () => {
    const { page, cycle, opened } = setup();
    await opened();
    page.send.mockResolvedValueOnce({ new: [], changed: [] });
    cycle.open('f1');
    await settled();
    expect(page.send).toHaveBeenCalledExactlyOnceWith('open', 'f1', undefined);
    expect(cycle.changes()).toEqual(changesOf('f1'));
  });

  it('a view asked for earlier does not replace the one the guest got after writing', async () => {
    const { page, cycle, opened, away, visits } = setup();
    await opened();
    const quiet = deferred<GuestVisitView>();
    page.load.mockReturnValueOnce(quiet.promise).mockResolvedValueOnce(viewOf('written'));
    away(120);
    cycle.resume();
    await cycle.load();
    quiet.resolve(viewOf('earlier'));
    await settled();
    expect(page.view?.footprints[0].mark).toBe('written');
    expect(visits()).toEqual([{ f1: 'written' }]);
  });
});

describe('GuestVisitCycle: load', () => {
  it('shows the view whatever is open', async () => {
    const { page, cycle } = setup();
    page.busy = true;
    await cycle.load();
    expect(page.view?.footprints[0].mark).toBe('v2');
  });

  it('passes the error on, unless a later view is shown', async () => {
    const { page, cycle } = setup();
    page.load.mockRejectedValueOnce(new Error('offline'));
    await expect(cycle.load()).rejects.toThrow('offline');
    const earlier = deferred<GuestVisitView>();
    page.load.mockReturnValueOnce(earlier.promise);
    const first = cycle.load();
    await cycle.load();
    earlier.reject(new Error('offline'));
    await expect(first).resolves.toBeUndefined();
  });
});
