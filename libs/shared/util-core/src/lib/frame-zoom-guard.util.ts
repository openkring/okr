/**
 * Zoom guard for HTML we render into an `<iframe srcdoc>` (email previews, mail layouts, signatures).
 *
 * An iframe is its own document: the app-wide guard (libs/shared/ui/src/styles/zoom-guard.css) does
 * not reach inside it, so a double-tap on the preview zoomed the whole app on iPad. WebKit blocks
 * double-tap zoom only for `touch-action: none` or `manipulation` — not for the long form
 * `pan-x pan-y pinch-zoom` — so this uses `manipulation`, which keeps pinch-zoom. `inherit` carries it
 * into nested scroll containers, where WebKit would otherwise restart at `auto`. `:where()` keeps
 * specificity at 0, so the previewed HTML's own touch-action rules still win.
 */
export const FRAME_ZOOM_GUARD_STYLE = '<style>html{touch-action:manipulation}:where(body *){touch-action:inherit}</style>';

/**
 * Adds {@link FRAME_ZOOM_GUARD_STYLE} to HTML destined for an `<iframe srcdoc>`: right before the
 * first `</head>`, or in front of a fragment that has no head. Empty content stays empty.
 */
export function withFrameZoomGuard(html: string): string {
  if (!html) return html;
  const headEnd = html.search(/<\/head>/i);
  if (headEnd < 0) return FRAME_ZOOM_GUARD_STYLE + html;
  return html.slice(0, headEnd) + FRAME_ZOOM_GUARD_STYLE + html.slice(headEnd);
}
