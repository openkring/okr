/**
 * The recovery kit («Notfall-Kit») as a print-friendly sheet.
 *
 * There is no PDF library in the web bundle (pdf-lib lives in the Cloud Functions only, and no new
 * dependency may be added), so the kit is an HTML page in a hidden iframe that the browser prints; the
 * print dialog offers «Als PDF sichern» on every platform. Nothing is uploaded or stored: the code exists
 * only in this iframe, which is removed right after printing.
 */

export interface RecoveryKitTexts {
  docTitle: string;
  docText: string;
  codeLabel: string;
  /** e.g. «Erstellt am {date}», already filled */
  created: string;
  /** the tenant / app name shown in the footer */
  appName?: string;
}

const escapeHtml = (s: string): string =>
  (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** The complete HTML of the sheet (exported for tests and for a preview). */
export function recoveryKitHtml(code: string, t: RecoveryKitTexts): string {
  const groups = (code ?? '').split('-').map((g) => `<span class="g">${escapeHtml(g)}</span>`).join('<span class="d">-</span>');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escapeHtml(t.docTitle)}</title>
<style>
  @page { size: A4; margin: 20mm; }
  body { font-family: -apple-system, 'Helvetica Neue', Arial, sans-serif; color: #111; }
  h1 { font-size: 22pt; margin: 0 0 8mm; }
  p { font-size: 12pt; line-height: 1.5; max-width: 150mm; }
  .label { font-size: 10pt; text-transform: uppercase; letter-spacing: 1px; color: #555; margin-top: 12mm; }
  .code { font-family: 'SF Mono', Menlo, Consolas, monospace; font-size: 22pt; font-weight: 600;
          border: 2px solid #111; border-radius: 4mm; padding: 6mm 8mm; display: inline-block; margin-top: 2mm; }
  .g { letter-spacing: 2px; } .d { color: #888; margin: 0 1mm; }
  .meta { font-size: 10pt; color: #555; margin-top: 12mm; }
</style></head>
<body>
  <h1>${escapeHtml(t.docTitle)}</h1>
  <p>${escapeHtml(t.docText)}</p>
  <div class="label">${escapeHtml(t.codeLabel)}</div>
  <div class="code">${groups}</div>
  <div class="meta">${escapeHtml(t.created)}${t.appName ? ' · ' + escapeHtml(t.appName) : ''}</div>
</body></html>`;
}

/** Opens the print dialog for the kit; resolves once the dialog was shown (or printing is impossible). */
export async function printRecoveryKit(code: string, t: RecoveryKitTexts): Promise<void> {
  if (typeof document === 'undefined') return;
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
  iframe.srcdoc = recoveryKitHtml(code, t);
  await new Promise<void>((resolve) => {
    iframe.onload = () => resolve();
    document.body.appendChild(iframe);
  });
  const w = iframe.contentWindow;
  const cleanup = () => iframe.remove();
  try {
    w?.addEventListener('afterprint', () => setTimeout(cleanup, 0), { once: true });
    w?.focus();
    w?.print();
  } finally {
    // print() blocks on most desktop browsers; on others (iOS) it returns at once — remove the
    // sheet a little later so the dialog still has its content
    setTimeout(cleanup, 60_000);
  }
}
