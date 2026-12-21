import { Capacitor } from '@capacitor/core';
import { Haptics, NotificationType } from '@capacitor/haptics';

import { TimerSound } from '@okr/instruments-clock-util';

/** Tone sequences per end sound: [frequency Hz, start s, length s]. Synthesised, so there is no audio asset to ship. */
const PATTERNS: Record<TimerSound, [number, number, number][]> = {
  bell: [[880, 0, 0.9], [880, 1.1, 0.9], [880, 2.2, 0.9]],
  beep: [[1000, 0, 0.15], [1000, 0.3, 0.15], [1000, 0.6, 0.15], [1000, 1.2, 0.15], [1000, 1.5, 0.15], [1000, 1.8, 0.15]],
  chime: [[659, 0, 0.6], [523, 0.6, 0.6], [587, 1.2, 0.6], [392, 1.8, 1.2]],
};

/**
 * End sound and vibration of the timer. The AudioContext is created on a user tap (`prime`, from «Start»),
 * because iOS keeps a context made later muted.
 */
export class ClockSound {
  private context?: AudioContext;

  public prime(): void {
    try {
      if (!this.context) {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        this.context = new Ctor();
      }
      if (this.context.state === 'suspended') void this.context.resume();
    } catch {
      // no audio on this device: the alert and the vibration remain
    }
  }

  public play(sound: TimerSound): void {
    this.prime();
    const ctx = this.context;
    if (ctx) {
      const t0 = ctx.currentTime + 0.05;
      for (const [freq, start, length] of PATTERNS[sound]) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = sound === 'beep' ? 'square' : 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0 + start);
        gain.gain.exponentialRampToValueAtTime(0.3, t0 + start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + start + length);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0 + start);
        osc.stop(t0 + start + length + 0.05);
      }
    }
    void this.vibrate();
  }

  /** A short tick for «Runde» on the phone. */
  public async tap(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try { await Haptics.selectionChanged(); } catch { /* no haptics */ }
  }

  private async vibrate(): Promise<void> {
    try {
      if (Capacitor.isNativePlatform()) await Haptics.notification({ type: NotificationType.Warning });
      else navigator.vibrate?.([300, 150, 300, 150, 300]);
    } catch {
      // no vibration on this device
    }
  }
}
