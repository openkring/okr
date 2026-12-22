/**
 * Browser-side exports of a rendered QR-Code SVG: PNG rasterisation and a print view. Both work on the
 * self-generated SVG string of `buildQrSvg`, which contains no scripts and no external references.
 */

/** Rasterises the SVG to a square PNG of `size` pixels, without smoothing so the module edges stay crisp. */
export async function svgToPngBlob(svg: string, size: number): Promise<Blob> {
  // The SVG only carries a viewBox; an <img> needs an intrinsic size to draw it at full resolution.
  const sized = svg.replace('<svg ', `<svg width="${size}" height="${size}" `);
  const url = URL.createObjectURL(new Blob([sized], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    img.width = size;
    img.height = size;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('qr-code: svg could not be loaded'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('qr-code: no 2d canvas');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, size, size);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('qr-code: png encoding failed'))), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/**
 * Prints the code (8 cm square) with the encoded text underneath, through a hidden iframe so the app
 * page itself is not printed. Only for the browser: the native WebViews do not print reliably.
 */
export function printQrSvg(svg: string, caption: string, title: string): void {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0;';
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    iframe.remove();
    return;
  }
  doc.open();
  doc.write(
    `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>` +
    '@page{margin:2cm}body{font-family:system-ui,sans-serif;text-align:center;margin:0}' +
    '.qr svg{width:8cm;height:8cm}p{margin-top:.5cm;font-size:11pt;overflow-wrap:anywhere;white-space:pre-wrap}' +
    `</style></head><body><div class="qr">${svg}</div><p>${escapeHtml(caption)}</p></body></html>`,
  );
  doc.close();
  const cleanup = (): void => { setTimeout(() => iframe.remove(), 0); };
  win.addEventListener('afterprint', cleanup, { once: true });
  win.focus();
  win.print();
  // Safari does not always fire afterprint on an iframe; drop it after a minute at the latest.
  setTimeout(() => iframe.isConnected && iframe.remove(), 60_000);
}
