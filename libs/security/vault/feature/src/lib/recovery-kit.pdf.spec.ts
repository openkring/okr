import { describe, expect, it, vi } from 'vitest';
import { buildRecoveryKitPdf, saveRecoveryKit, type RecoveryKitTexts } from './recovery-kit.pdf';

const CODE = 'ABCD-EFGH-JKLM-NPQR-STUV-WXYZ';
const texts: RecoveryKitTexts = {
  docTitle: 'Notfall-Kit',
  docText: 'Bewahre diesen Code an einem sicheren Ort auf. Mit ihm kommst du wieder an deine Daten.',
  codeLabel: 'Dein Notfall-Code',
  created: 'Erstellt am 05.12.2026',
  appName: 'Kring',
};

describe('recovery kit pdf', () => {
  it('builds a one-page PDF titled with the kit title', async () => {
    const bytes = await buildRecoveryKitPdf(CODE, texts);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe(texts.docTitle);
    expect(doc.getSubject()).toBeUndefined();
  });
  it('falls back to the HTML sheet when the PDF cannot be built', async () => {
    const fallback = vi.fn();
    const t = { ...texts, docText: 'Haken ✓' }; // ✓ is outside WinAnsi
    expect(await saveRecoveryKit(CODE, t, fallback)).toBe('html');
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fallback).toHaveBeenCalledWith(CODE, t);
  });
  it('does not call the fallback when the PDF is built', async () => {
    const fallback = vi.fn();
    expect(await saveRecoveryKit(CODE, texts, fallback)).toBe('pdf');
    expect(fallback).not.toHaveBeenCalled();
  });
});
