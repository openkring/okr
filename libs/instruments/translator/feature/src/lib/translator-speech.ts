/** Read-aloud with the device's own voices (`speechSynthesis`); voices per language vary by device. */
export class ReadAloud {
  public readonly supported = typeof window !== 'undefined' && 'speechSynthesis' in window;

  public speak(text: string, lang: string, onEnd: () => void): void {
    if (!this.supported) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.onend = onEnd;
    u.onerror = onEnd;
    speechSynthesis.speak(u);
  }

  public stop(): void {
    if (this.supported) speechSynthesis.cancel();
  }
}
