/** The part of the Web Speech API's SpeechRecognition the dictation uses (lib.dom has only the events). */
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  start(): void;
  stop(): void;
}

type RecognitionCtor = new () => Recognition;

export interface DictationOptions {
  /** true (default): keeps listening over pauses, for a text; false: ends after the first phrase, for a search word. */
  continuous?: boolean;
  /** Fires when the browser really listens, i.e. after the permission prompt. */
  onStart?: () => void;
}

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Dictation over the Web Speech API: Chrome and Safari, not Firefox nor the native app's web view —
 * `supported` is false there and the mic button is hidden. Browsers send the audio to Apple/Google.
 */
export class Dictation {
  public readonly supported = recognitionCtor() !== null;
  private recognition: Recognition | null = null;

  /**
   * Starts listening in `lang`; `onText` receives everything recognised so far (final + interim),
   * `onEnd` fires once when listening stops (silence, `stop()`, error) with the error code, if any.
   */
  public start(lang: string, onText: (text: string) => void, onEnd: (error?: string) => void, options: DictationOptions = {}): void {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    this.stop();
    const r = new Ctor();
    let error: string | undefined;
    r.lang = lang;
    r.continuous = options.continuous ?? true;
    r.interimResults = true;
    r.onstart = () => options.onStart?.();
    r.onresult = (event) => {
      let text = '';
      for (let i = 0; i < event.results.length; i++) text += event.results[i][0].transcript;
      onText(text.trim());
    };
    r.onerror = (event) => {
      error = event?.error ?? 'unknown';
      r.stop();
    };
    r.onend = () => {
      if (this.recognition === r) this.recognition = null;
      onEnd(error);
    };
    this.recognition = r;
    r.start();
  }

  public stop(): void {
    this.recognition?.stop();
  }
}
