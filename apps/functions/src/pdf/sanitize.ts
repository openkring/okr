// apps/functions/src/pdf/sanitize.ts
//
// Sanitize untrusted (admin-supplied "raw HTML mode") HTML before Puppeteer
// rendering. The previous implementation only stripped <script> via regex, which
// left <iframe>, <img onerror>, <link>, etc. able to execute and fire outbound
// requests (SSRF / data exfiltration from the function's network — M-4).
//
// This uses sanitize-html with a document-oriented allowlist that keeps rich
// formatting + inline styles but removes active-content tags and event handlers.
// It is paired with Puppeteer request blocking in raw-HTML mode (generate-document)
// so that any url() in CSS / <img>/<style> cannot reach the network.
//
// sanitize-html is imported dynamically (and marked esbuild-external) so it is not
// loaded at cold start for non-pdf functions.

// Allowlist tuned for printable documents (kept as a plain object — sanitize-html
// is loaded dynamically and untyped here on purpose, see note above).
const SANITIZE_OPTIONS = {
  allowedTags: [
    'html', 'head', 'body', 'style',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'span', 'br', 'hr', 'blockquote', 'pre', 'code',
    'strong', 'b', 'em', 'i', 'u', 's', 'small', 'sub', 'sup', 'mark',
    'ul', 'ol', 'li', 'dl', 'dt', 'dd',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
    'a', 'img', 'figure', 'figcaption',
  ],
  // Dangerous tags (script, iframe, object, embed, form, base, link, meta) are not
  // listed, so sanitize-html drops them entirely.
  allowedAttributes: {
    '*': ['style', 'class', 'id', 'align', 'width', 'height'],
    a: ['href', 'name', 'target'],
    img: ['src', 'alt', 'width', 'height'],
    col: ['span', 'width'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan'],
    table: ['border', 'cellpadding', 'cellspacing'],
  },
  // No javascript:/http:/file:/ftp: — only TLS URLs, data URIs and mailto links.
  allowedSchemes: ['https', 'data', 'mailto'],
  allowedSchemesByTag: { img: ['https', 'data'] },
  allowProtocolRelative: false,
  // <style> is kept for document layout; its url()s cannot fetch anything because
  // raw-HTML rendering blocks all external network (see generate-document.ts).
  allowVulnerableTags: true,
};

/** A `transformTags` entry: the margin goes first, so a margin the author set wins. */
function withMargin(margin: string) {
  return (tagName: string, attribs: Record<string, string>) => ({
    tagName,
    attribs: { ...attribs, style: attribs['style'] ? `margin:${margin};${attribs['style']}` : `margin:${margin}` },
  });
}

async function sanitizeWith(html: string, options: Record<string, unknown>): Promise<string> {
  const sanitize = (await import('sanitize-html')).default;
  return sanitize(html, options);
}

/** Sanitize untrusted HTML for Puppeteer rendering. */
export function sanitizeHtml(html: string): Promise<string> {
  return sanitizeWith(html, SANITIZE_OPTIONS);
}

// A composed mail is read in a mail client and has its own policy: no document structure or <style>
// (the layout supplies them, and a <style> block in the body could restyle the whole mail), only inline
// style attributes. Links take https, http, mailto and tel (plain http and tel are normal in typed text);
// `data:` is for images only, never for a link. Images stay https or data, so the reader's client does
// not fetch over cleartext.
const EMAIL_SANITIZE_OPTIONS = {
  allowedTags: SANITIZE_OPTIONS.allowedTags.filter((tag) => !['html', 'head', 'body', 'style'].includes(tag)),
  allowedAttributes: SANITIZE_OPTIONS.allowedAttributes,
  allowedSchemes: ['https', 'http', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['https', 'data'] },
  allowProtocolRelative: false,
  // The standard layout sets `p { margin:0; }` for the reset text, which would run typed paragraphs together.
  transformTags: { p: withMargin('0 0 16px') },
};

/** Sanitize the body of a composed mail (composer, mail jobs, invoice mails). */
export function sanitizeEmailBody(html: string): Promise<string> {
  return sanitizeWith(html, EMAIL_SANITIZE_OPTIONS);
}

// A reset mail carries a link that opens an account, and its templates are tenant-editable. Everything
// that could read or lead away the link goes: <style> (attribute selectors read an href), comments, active
// content, and every attribute that fetches or runs something from an <a>. The output is well-formed
// whatever went in, which is what lets `placeResetLink` check it, and it is what gets sent.
const RESET_MAIL_SANITIZE_OPTIONS = {
  allowedTags: [
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col',
    'div', 'span', 'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'strong', 'b', 'em', 'i', 'u', 'small', 'a', 'img', 'ul', 'ol', 'li', 'center', 'blockquote',
  ],
  allowedAttributes: {
    '*': ['style', 'align', 'valign', 'width', 'height', 'bgcolor', 'role', 'cellpadding', 'cellspacing', 'border', 'colspan', 'rowspan', 'dir'],
    a: ['href', 'target', 'rel', 'title'],
    img: ['src', 'alt', 'width', 'height'],
  },
  allowedSchemes: ['https', 'mailto'],
  allowedSchemesByTag: { a: ['https', 'mailto'], img: ['https'] },
  allowProtocolRelative: false,
  // The default list, plus the document title that would otherwise land in the mail as text.
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'title'],
  // The layout's `p { margin:0; }` block is gone, and the seeded text spaces itself with `<p>&nbsp;</p>`.
  transformTags: { p: withMargin('0') },
};

// The clipping box of a footer is a <section>, which is no allowed tag: it stays as a <div>.
const RESET_MAIL_WITH_FOOTER_OPTIONS = {
  ...RESET_MAIL_SANITIZE_OPTIONS,
  transformTags: { ...RESET_MAIL_SANITIZE_OPTIONS.transformTags, section: 'div' },
};

/** The rendered html of a password-reset mail, as it may be sent. Never used for other mail. */
export function sanitizeResetMail(html: string, hasFooter = false): Promise<string> {
  return sanitizeWith(html, hasFooter ? RESET_MAIL_WITH_FOOTER_OPTIONS : RESET_MAIL_SANITIZE_OPTIONS);
}

// A footer is tenant-editable and goes into a public page as well as into mail. It is built on the reset
// mail's tags and adds a list of style properties (nothing that places or stacks) and a strict grammar for
// their values. That alone does not keep it inside its own box (a large padding or font still overflows):
// the footer renderer puts the result into a clipping wrapper.

// What a browser could read differently from the parser is refused, not interpreted: no backslash (css
// escapes), no open comment, no string across a line break (it ends there for the browser, not for
// postcss), and no function but colours and `calc` (so no `url`, `var`, `expression` or `image-set`).
// The leading lookahead is a second guard for `url`, `expression` and `var`, inside strings too.
const STYLE_VALUE = /^(?![\s\S]*(?:url|expression|var)\()(?:"[^"\\\n\r\f]*"|'[^'\\\n\r\f]*'|(?:rgba?|hsla?|calc)\((?:[a-z0-9\s.,%+*-]|\/(?!\*))*\)|\/(?!\*)|[a-z0-9\s#%.,+-])*$/i;
// A margin takes no minus at all, which also covers `calc(0px - 500px)`.
const MARGIN_VALUE = new RegExp(`^(?![^-]*-)${STYLE_VALUE.source.slice(1)}`, 'i');
const DISPLAY = /^(?:block|inline|inline-block|table(?:-[a-z]+)*)$/i;

const BORDER_SIDES = ['', '-top', '-right', '-bottom', '-left'];

const FOOTER_PROPERTIES = [
  'color', 'background-color',
  'font', 'font-family', 'font-size', 'font-style', 'font-variant', 'font-weight', 'font-stretch',
  'line-height', 'letter-spacing', 'text-align', 'text-decoration', 'text-transform', 'vertical-align', 'white-space',
  'width', 'max-width', 'height',
  ...BORDER_SIDES.flatMap((side) => ['', '-width', '-style', '-color'].map((part) => `border${side}${part}`)),
  'border-radius', 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius',
  'border-collapse', 'border-spacing',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
];

const FOOTER_STYLES: Record<string, RegExp[]> = {
  ...Object.fromEntries(FOOTER_PROPERTIES.map((property) => [property, [STYLE_VALUE]])),
  ...Object.fromEntries(['margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left'].map((property) => [property, [MARGIN_VALUE]])),
  display: [DISPLAY],
};

// The schemes are checked on the whole address: the scheme lists alone would let a relative one through,
// which has no meaning in a mail and would point into the app on a page.
const FOOTER_LINK = /^(?:https:\/\/|mailto:|tel:)/i;
const FOOTER_IMAGE = /^https:\/\//i;

/** A `transformTags` entry that drops an address attribute unless it matches. */
function onlyAddress(name: 'href' | 'src', allowed: RegExp) {
  return (tagName: string, attribs: Record<string, string>) => {
    const { [name]: address, ...rest } = attribs;
    return { tagName, attribs: address !== undefined && allowed.test(address) ? attribs : rest };
  };
}

const FOOTER_SANITIZE_OPTIONS = {
  ...RESET_MAIL_SANITIZE_OPTIONS,
  allowedSchemes: ['https', 'mailto', 'tel'],
  allowedSchemesByTag: { a: ['https', 'mailto', 'tel'], img: ['https'] },
  nonTextTags: [...RESET_MAIL_SANITIZE_OPTIONS.nonTextTags, 'iframe'],
  allowedStyles: { '*': FOOTER_STYLES },
  transformTags: { a: onlyAddress('href', FOOTER_LINK), img: onlyAddress('src', FOOTER_IMAGE) },
};

/** The filled html of a footer template, as it may be sent or put into a page. */
export function sanitizeFooter(html: string): Promise<string> {
  return sanitizeWith(html, FOOTER_SANITIZE_OPTIONS);
}
