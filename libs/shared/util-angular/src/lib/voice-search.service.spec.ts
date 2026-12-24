import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./platform.util', () => ({ isNativePlatform: () => false }));

import { VoiceSearchService } from './voice-search.service';

class FakeRecognition {
  public static last: FakeRecognition;
  public lang = '';
  public continuous = true;
  public onstart: (() => void) | null = null;
  public onresult: ((event: unknown) => void) | null = null;
  public onerror: ((event: { error: string }) => void) | null = null;
  public onend: (() => void) | null = null;
  public start = vi.fn();
  public stop = vi.fn(() => this.onend?.());
  constructor() { FakeRecognition.last = this; }
  public say(text: string): void { this.onresult?.({ results: [[{ transcript: text }]] }); }
}

describe('VoiceSearchService', () => {
  let service: VoiceSearchService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    service = new VoiceSearchService();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('starts in the same call, for one phrase in Swiss German', () => {
    service.listen('de');
    expect(FakeRecognition.last.start).toHaveBeenCalledTimes(1);
    expect(FakeRecognition.last).toMatchObject({ lang: 'de-CH', continuous: false });
    expect(service.state()).toBe('listening');
  });

  it('keeps the text and stops once it has settled', () => {
    service.listen('de');
    FakeRecognition.last.say('Bruno');
    vi.advanceTimersByTime(1500);
    expect(service.text()).toBe('Bruno');
    expect(service.state()).toBe('idle');
  });

  it('stops after silence', () => {
    service.listen('de');
    FakeRecognition.last.onstart?.();
    vi.advanceTimersByTime(8000);
    expect(service.state()).toBe('failed');
  });

  it('tells a refused microphone from a failure', () => {
    service.listen('de');
    FakeRecognition.last.onerror?.({ error: 'not-allowed' });
    expect(service.state()).toBe('denied');
    service.listen('de');
    FakeRecognition.last.onerror?.({ error: 'network' });
    expect(service.state()).toBe('failed');
  });

  it('ignores late events of an earlier phrase', () => {
    service.listen('de');
    const first = FakeRecognition.last;
    service.listen('de');
    first.say('alt');
    first.onend?.();
    expect(service.text()).toBe('');
    expect(service.state()).toBe('listening');
  });

  it('is not supported without the browser API', () => {
    vi.unstubAllGlobals();
    expect(new VoiceSearchService().supported).toBe(false);
  });
});
