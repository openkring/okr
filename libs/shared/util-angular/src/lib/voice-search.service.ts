import { Injectable, signal } from '@angular/core';

import { speechLocale } from '@okr/shared-util-core';

import { Dictation } from './dictation';
import { isNativePlatform } from './platform.util';

/** `denied`: the microphone is not allowed; `failed`: nothing understood, no network, … */
export type VoiceSearchState = 'idle' | 'listening' | 'denied' | 'failed';

/** Nothing said for this long: stop, so the microphone never stays open on an unattended kiosk. */
const SILENCE_MS = 8000;
/** Safari does not always end by itself after the phrase: stop once the text has settled. */
const SETTLED_MS = 1500;

/**
 * Turns one spoken phrase into a search term. A root service, because listening has to start inside the tap on
 * the mic button (browsers demand the gesture), before the lazily loaded picker that shows the text exists.
 * The picker's `okr-header [voice]="true"` takes `text` as its search term.
 */
@Injectable({ providedIn: 'root' })
export class VoiceSearchService {
  private readonly dictation = new Dictation();
  /** Hidden in the native apps: their web view has no permission text for speech recognition. */
  public readonly supported = this.dictation.supported && !isNativePlatform();

  private readonly _state = signal<VoiceSearchState>('idle');
  private readonly _text = signal('');
  public readonly state = this._state.asReadonly();
  /** Everything understood so far; empty again when a new phrase starts. */
  public readonly text = this._text.asReadonly();

  /** Counts the phrases: late events of an earlier one are ignored. */
  private session = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** Listens to one phrase. `lang` is the app language ('de'). Call it straight from the tap, without an await before. */
  public listen(lang: string): void {
    if (!this.supported) return;
    this.reset();
    const session = this.session;
    const isCurrent = () => session === this.session;
    this._state.set('listening');
    try {
      this.dictation.start(speechLocale(lang),
        (text) => {
          if (!isCurrent()) return;
          this._text.set(text);
          this.stopAfter(SETTLED_MS);
        },
        (error) => {
          if (isCurrent()) this.finish(error);
        },
        { continuous: false, onStart: () => { if (isCurrent()) this.stopAfter(SILENCE_MS); } });
    } catch (error) {
      console.warn('VoiceSearchService.listen:', error);
      this.finish('failed');
    }
  }

  /** Stops listening and keeps what was understood. */
  public stop(): void {
    clearTimeout(this.timer);
    this.dictation.stop();
  }

  /** Stops listening and ignores what is still to come; the text stays. For a user who starts typing. */
  public cancel(): void {
    this.session++;
    this.stop();
    this._state.set('idle');
  }

  /** Stops listening and forgets the text, e.g. when the picker closes. */
  public reset(): void {
    this.cancel();
    this._text.set('');
  }

  private finish(error?: string): void {
    clearTimeout(this.timer);
    if (error === 'not-allowed' || error === 'service-not-allowed') this._state.set('denied');
    else this._state.set(this._text() ? 'idle' : 'failed');
  }

  private stopAfter(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.dictation.stop(), ms);
  }
}
