import { describe, expect, it } from 'vitest';

import { iframeHost, iframeLoadEvent, iframeProblemOf, initialIframeState, isFramableInIosApp, nextIframeState } from './iframe-load.util';

describe('initialIframeState', () => {
  it('loads an allowed page only when online', () => {
    expect(initialIframeState(true, true)).toBe('loading');
    expect(initialIframeState(true, false)).toBe('offline');
  });

  it('blocks a page off the allowlist, online or not', () => {
    expect(initialIframeState(false, true)).toBe('blocked');
    expect(initialIframeState(false, false)).toBe('blocked');
  });

  it('never tries a page this client cannot frame', () => {
    expect(initialIframeState(true, true, false)).toBe('external');
    expect(initialIframeState(true, false, false)).toBe('external');
    expect(initialIframeState(false, true, false)).toBe('blocked');
  });
});

describe('nextIframeState', () => {
  it('shows the page on load, also after the timeout', () => {
    expect(nextIframeState('loading', 'load', true)).toBe('loaded');
    expect(nextIframeState('timeout', 'load', true)).toBe('loaded');
  });

  it('keeps refused and offline when the browser loads its own error page', () => {
    expect(nextIframeState('refused', 'load', true)).toBe('refused');
    expect(nextIframeState('offline', 'load', false)).toBe('offline');
  });

  it('reports a missing connection instead of a silent website', () => {
    expect(nextIframeState('loading', 'timeout', true)).toBe('timeout');
    expect(nextIframeState('loading', 'timeout', false)).toBe('offline');
  });

  it('ignores a timeout once the page is there', () => {
    expect(nextIframeState('loaded', 'timeout', true)).toBe('loaded');
  });

  it('reports a refusal even when load came first', () => {
    expect(nextIframeState('loaded', 'refused', true)).toBe('refused');
    expect(nextIframeState('blocked', 'refused', true)).toBe('blocked');
  });

  it('keeps external whatever happens', () => {
    expect(nextIframeState('external', 'load', true)).toBe('external');
    expect(nextIframeState('external', 'timeout', true)).toBe('external');
    expect(nextIframeState('external', 'refused', true)).toBe('external');
  });
});

describe('isFramableInIosApp', () => {
  it('knows the hosts whose frame-ancestors leave out the iOS app', () => {
    expect(isFramableInIosApp('www.siscontrol.ch')).toBe(false);
    expect(isFramableInIosApp('WWW.siscontrol.ch')).toBe(false);
    expect(isFramableInIosApp('live.andermatt-sedrun-disentis.ch')).toBe(true);
    expect(isFramableInIosApp('')).toBe(true);
  });
});

describe('iframeLoadEvent', () => {
  it('counts an unreadable document as the page of another website', () => {
    expect(iframeLoadEvent(undefined, false)).toBe('load');
    expect(iframeLoadEvent('about:blank', false)).toBeUndefined();
  });

  it('counts a page of the app only once its own document is there', () => {
    expect(iframeLoadEvent('about:blank', true)).toBeUndefined();
    expect(iframeLoadEvent('https://app.example.com/assets/embed/map.html', true)).toBe('load');
    expect(iframeLoadEvent('capacitor://localhost/assets/embed/map.html', true)).toBe('load');
    expect(iframeLoadEvent(undefined, true)).toBe('refused');
  });
});

describe('iframeProblemOf', () => {
  it('has a problem only when the page is neither loading nor shown', () => {
    expect(iframeProblemOf('loading')).toBeUndefined();
    expect(iframeProblemOf('loaded')).toBeUndefined();
    expect(iframeProblemOf('timeout')).toBe('timeout');
  });
});

describe('iframeHost', () => {
  it('returns the host of a web address only', () => {
    expect(iframeHost('https://WWW.siscontrol.ch/report?legend=true')).toBe('www.siscontrol.ch');
    expect(iframeHost('javascript:alert(1)')).toBe('');
    expect(iframeHost('frame-src')).toBe('');
    expect(iframeHost(undefined)).toBe('');
  });
});
