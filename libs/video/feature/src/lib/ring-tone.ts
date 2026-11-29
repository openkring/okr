import { warn } from '@okr/shared-util-core';

/** One ring: two tones together for this long, then silence for the rest of the cycle. */
const RING_ON_MS = 1000;
const RING_CYCLE_MS = 3000;
/** The classic two-tone ring (440 + 480 Hz). */
const RING_FREQUENCIES = [440, 480];
/** Modest: a ring, not an alarm. Each of the two oscillators gets half of it. */
const RING_VOLUME = 0.12;
/** Fade in and out, so the tone starts and stops without a click. */
const RING_RAMP_S = 0.03;

type AudioContextCtor = new () => AudioContext;

/**
 * The ring of an incoming video call (spec 1.187 §6, ruling R3): synthesised with the Web Audio API, no sound file.
 * The `AudioContext` is created by `start()` — only when a call rings, never at load — and closed by `stop()`.
 *
 * A browser may refuse sound without a prior tap on the page (autoplay policy): the context then stays suspended
 * and nothing is heard. That is accepted — the ringing screen shows all the same — and never reported as an error.
 */
export class RingTone {
  private context: AudioContext | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  public start(): void {
    if (this.context) return;
    const Ctor = audioContextCtor();
    if (!Ctor) return;
    try {
      this.context = new Ctor();
    } catch (err) {
      warn(`RingTone.start: ${err}`);
      return;
    }
    // blocked by the autoplay policy: stays suspended and silent, which is fine
    this.context.resume().catch(() => undefined);
    this.ring();
    this.timer = setInterval(() => this.ring(), RING_CYCLE_MS);
  }

  public stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    const context = this.context;
    this.context = undefined;
    context?.close().catch(() => undefined);
  }

  /** Schedules one ring of RING_ON_MS on the context's clock. */
  private ring(): void {
    const context = this.context;
    if (!context || context.state === 'closed') return;
    try {
      const t0 = context.currentTime;
      const t1 = t0 + RING_ON_MS / 1000;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(RING_VOLUME / RING_FREQUENCIES.length, t0 + RING_RAMP_S);
      gain.gain.setValueAtTime(RING_VOLUME / RING_FREQUENCIES.length, t1 - RING_RAMP_S);
      gain.gain.linearRampToValueAtTime(0, t1);
      gain.connect(context.destination);
      for (const frequency of RING_FREQUENCIES) {
        const oscillator = context.createOscillator();
        oscillator.type = 'sine';
        oscillator.frequency.value = frequency;
        oscillator.connect(gain);
        oscillator.start(t0);
        oscillator.stop(t1);
      }
    } catch (err) {
      warn(`RingTone.ring: ${err}`);
    }
  }
}

function audioContextCtor(): AudioContextCtor | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as Window & { webkitAudioContext?: AudioContextCtor };
  return window.AudioContext ?? w.webkitAudioContext;
}
