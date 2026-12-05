/**
 * The recovery kit («Notfall-Kit») as a one-page A4 PDF, built in the browser with pdf-lib.
 *
 * pdf-lib is loaded lazily (`await import('pdf-lib')` inside {@link buildRecoveryKitPdf} only), so it
 * never enters an eager bundle. If the PDF cannot be built or offered, {@link saveRecoveryKit} falls back
 * to the print-friendly HTML sheet ({@link printRecoveryKit}). Nothing is uploaded or stored, and the code
 * never goes into the PDF metadata (title only).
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

const MM = 72 / 25.4;

/** Splits text into lines no wider than maxWidth for the given measuring function. */
function wrapText(text: string, width: (s: string) => number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of (text ?? '').split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && width(next) > maxWidth) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

/** Builds the kit as a one-page A4 PDF. pdf-lib is imported lazily, here and nowhere else. */
export async function buildRecoveryKitPdf(code: string, t: RecoveryKitTexts): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.setTitle(t.docTitle); // title only: the code never goes into metadata
  const page = doc.addPage([595.28, 841.89]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const text = await doc.embedFont(StandardFonts.Helvetica);
  const mono = await doc.embedFont(StandardFonts.CourierBold);
  const black = rgb(0.07, 0.07, 0.07);
  const grey = rgb(0.33, 0.33, 0.33);
  const left = 20 * MM;
  let y = page.getHeight() - 20 * MM - 22;

  page.drawText(t.docTitle, { x: left, y, size: 22, font: bold, color: black });
  y -= 22 + 8 * MM;

  for (const line of wrapText(t.docText, (s) => text.widthOfTextAtSize(s, 12), 150 * MM)) {
    page.drawText(line, { x: left, y, size: 12, font: text, color: black });
    y -= 18;
  }

  y -= 12 * MM;
  page.drawText(t.codeLabel.toUpperCase(), { x: left, y, size: 10, font: text, color: grey });
  y -= 6;

  const pad = 6 * MM;
  const codeWidth = mono.widthOfTextAtSize(code, 22);
  const boxHeight = 22 + 2 * pad;
  page.drawRectangle({ x: left, y: y - boxHeight, width: codeWidth + 2 * pad, height: boxHeight, borderColor: black, borderWidth: 2 });
  page.drawText(code, { x: left + pad, y: y - boxHeight + pad + 4, size: 22, font: mono, color: black });
  y -= boxHeight + 12 * MM;

  page.drawText(t.appName ? `${t.created} · ${t.appName}` : t.created, { x: left, y, size: 10, font: text, color: grey });
  return doc.save();
}

/**
 * Offers the kit as «Notfall-Kit.pdf». Any error (e.g. a character outside WinAnsi) falls back to the HTML
 * sheet. The fallback is injectable so tests stay off the real iframe / window.print.
 */
export async function saveRecoveryKit(
  code: string,
  t: RecoveryKitTexts,
  fallback: (code: string, t: RecoveryKitTexts) => void | Promise<void> = printRecoveryKit,
): Promise<'pdf' | 'html'> {
  try {
    const bytes = await buildRecoveryKitPdf(code, t);
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Notfall-Kit.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    return 'pdf';
  } catch {
    await fallback(code, t);
    return 'html';
  }
}
