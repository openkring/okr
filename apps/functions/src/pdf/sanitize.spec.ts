import { describe, expect, it } from 'vitest';

import { sanitizeEmailBody, sanitizeFooter, sanitizeHtml, sanitizeResetMail } from './sanitize';

describe('sanitizeEmailBody', () => {
  it('keeps http links and images, drops scripts and handlers', async () => {
    const out = await sanitizeEmailBody('<a href="http://a.ch">x</a><img src="https://a.ch/a.png" onerror="y()"><script>z()</script>');
    expect(out).toContain('href="http://a.ch"');
    expect(out).toContain('<img');
    expect(out).not.toContain('onerror');
    expect(out).not.toContain('<script');
  });

  it('keeps tel and mailto links and drops javascript links', async () => {
    const out = await sanitizeEmailBody('<a href="tel:+41441234567">t</a><a href="mailto:a@b.ch">m</a><a href="javascript:alert(1)">j</a>');
    expect(out).toContain('href="tel:+41441234567"');
    expect(out).toContain('href="mailto:a@b.ch"');
    expect(out).not.toContain('javascript:');
  });

  it('keeps inline styles', async () => {
    expect(await sanitizeEmailBody('<div style="color:red">x</div>')).toContain('style="color:red"');
  });
});

describe('sanitizeEmailBody policy', () => {
  it('removes a <style> block and the document tags, with the style text', async () => {
    const out = await sanitizeEmailBody('<html><head><style>p{display:none}</style></head><body><p>x</p></body></html>');
    expect(out).not.toContain('<style');
    expect(out).not.toContain('display:none');
    expect(out).not.toMatch(/<(html|head|body)/);
    expect(out).toContain('>x</p>');
  });

  it('removes a data: link but keeps a data: image', async () => {
    const out = await sanitizeEmailBody('<a href="data:text/html;base64,PHNjcmlwdD4=">x</a><img src="data:image/png;base64,AAAA">');
    expect(out).not.toContain('href=');
    expect(out).toContain('src="data:image/png;base64,AAAA"');
  });

  it('keeps an inline-styled paragraph', async () => {
    expect(await sanitizeEmailBody('<p style="color:red;font-size:14px">x</p>')).toBe('<p style="margin:0 0 16px;color:red;font-size:14px">x</p>');
  });

  it('drops an http image', async () => {
    expect(await sanitizeEmailBody('<img src="http://a.ch/a.png">')).not.toContain('src=');
  });
});

describe('sanitizeEmailBody spacing', () => {
  it('gives a paragraph its own bottom margin, the layout resets it to 0', async () => {
    expect(await sanitizeEmailBody('<p>a</p><p></p><p>b</p>')).toBe('<p style="margin:0 0 16px">a</p><p style="margin:0 0 16px"></p><p style="margin:0 0 16px">b</p>');
  });

  it('lets a margin the author set win', async () => {
    expect(await sanitizeEmailBody('<p style="margin:0">a</p>')).toBe('<p style="margin:0 0 16px;margin:0">a</p>');
  });

  it('leaves other elements alone', async () => {
    expect(await sanitizeEmailBody('<div>a</div>')).toBe('<div>a</div>');
  });
});

describe('sanitizeHtml (documents)', () => {
  it('still refuses http links', async () => {
    expect(await sanitizeHtml('<a href="http://a.ch">x</a>')).not.toContain('href=');
  });
});

describe('sanitizeResetMail', () => {
  it('keeps the shape of the seeded mail', async () => {
    const html = await sanitizeResetMail(
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#fff;"><tr>'
      + '<td align="center" style="padding:24px;"><a href="https://a.ch" target="_blank"><img src="https://a.ch/l.png" alt="Logo" width="209" style="display:block;"></a></td></tr></table>'
    );
    expect(html).toContain('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#fff">');
    expect(html).toContain('<td align="center" style="padding:24px">');
    expect(html).toContain('<a href="https://a.ch" target="_blank">');
    expect(html).toContain('<img src="https://a.ch/l.png" alt="Logo" width="209" style="display:block" />');
  });

  it('keeps a token without a scheme as href', async () => {
    expect(await sanitizeResetMail('<a href="okr-reset-1234">x</a>')).toBe('<a href="okr-reset-1234">x</a>');
  });

  it('drops the document around the content, the title with its text', async () => {
    const html = await sanitizeResetMail('<!DOCTYPE html><html><head><title>Titel</title><meta charset="utf-8"></head><body><p>x</p></body></html>');
    expect(html).toBe('<p style="margin:0">x</p>');
  });

  it('gives a paragraph a margin of 0 and keeps its style', async () => {
    expect(await sanitizeResetMail('<p style="color:red">x</p>')).toBe('<p style="margin:0;color:red">x</p>');
    expect(await sanitizeResetMail('<p>&nbsp;</p>')).toContain('<p style="margin:0">');
  });

  it('drops style blocks, comments, conditional comments and active content', async () => {
    const html = await sanitizeResetMail('<style>a{color:red}</style><!-- c --><!--[if mso]><b>m</b><![endif]--><script>x()</script><noscript>n</noscript><svg></svg><math></math><base href="https://evil/"><form action="https://evil/"><textarea>t</textarea></form><p>ok</p>');
    expect(html).toBe('<p style="margin:0">ok</p>');
  });

  it('drops class, id, name, data, event and ping attributes', async () => {
    const html = await sanitizeResetMail('<a href="https://a.ch" class="c" id="i" name="n" data-x="1" onclick="x()" ping="https://evil/">x</a>');
    expect(html).toBe('<a href="https://a.ch">x</a>');
  });

  it('allows only https and mailto links and https images, nothing protocol-relative', async () => {
    expect(await sanitizeResetMail('<a href="mailto:a@b.ch">x</a>')).toContain('href="mailto:a@b.ch"');
    for (const href of ['http://a.ch', 'javascript:x()', 'data:text/html,x', 'tel:+41', '//evil/x']) {
      expect(await sanitizeResetMail(`<a href="${href}">x</a>`)).toBe('<a>x</a>');
    }
    for (const src of ['http://a.ch/x.png', 'data:image/png;base64,AA', '//evil/x.png']) {
      expect(await sanitizeResetMail(`<img src="${src}">`)).not.toContain('src=');
    }
  });
});

describe('sanitizeFooter', () => {
  const styled = (style: string): Promise<string> => sanitizeFooter(`<div style="${style}">x</div>`);
  const BARE = '<div>x</div>';

  it('leaves a simple table with inline styles unchanged', async () => {
    const html = '<table style="width:100%;border-top:1px solid #eeeeee;font-family:\'Helvetica Neue\', Arial, sans-serif"><tr>'
      + '<td style="padding:16px 0;color:rgb(85, 85, 85);text-align:center;font-size:14px;font-weight:bold;line-height:1.5;margin:0 auto;display:table-cell">x</td></tr></table>';
    expect(await sanitizeFooter(html)).toBe(html);
  });

  it('keeps !important on an allowed property and drops it with a forbidden one', async () => {
    expect(await styled('color:red !important;position:fixed !important')).toBe('<div style="color:red !important">x</div>');
  });

  it.each(['position:fixed', 'z-index:9', 'transform:scale(9)', 'float:left', 'inset:0', 'top:0', 'opacity:0', 'margin:-10px', 'margin-top:-1px',
    'margin:0 0 0 -500px', 'margin-top:calc(0px - 500px)', 'display:flex', 'display:none', 'POSITION:fixed', 'Position:fixed', 'border-image:url(https://a.ch/a.png) 30'])('removes %s', async (style) => {
    expect(await styled(style)).toBe(BARE);
  });

  it.each([
    'background-color:url(https://a.ch/a.png)', 'width:expression(alert(1))', 'color:var(--x)', 'color:URL(x)', 'color:Var(--x)',
    'color:ur\\6c(https://a.ch)', 'color:\\75rl(https://a.ch)', 'color:&#92;75rl(x)', 'po\\73ition:fixed', 'color:u/**/rl(x)', 'color:url/**/(x)',
    "border-image-source:image-set('http://a.ch/a.png' 1x)", "border:image-set('http://a.ch/a.png' 1x)",
  ])('removes %s', async (style) => {
    expect(await styled(style)).toBe(BARE);
  });

  it('lets nothing smuggle a declaration past the parser', async () => {
    // a css string ends at a line break for the browser, not for postcss
    expect(await styled("font-family:'a&#10;;position:fixed;'")).toBe(BARE);
    expect(await styled("font-family:'a&#12;;position:fixed;'")).toBe(BARE);
    // an open comment in one value would swallow the start of the next
    expect(await styled("width://**/*;font-family:'*/;position:fixed;'")).not.toMatch(/\/\*/);
    expect(await styled("width:calc(1px/*);font-family:'*/);position:fixed;'")).not.toMatch(/\/\*/);
    // postcss takes the comment out of `//**/*` and leaves a new opener behind, also inside a function
    expect(await styled('width:calc(1px//**/*)')).toBe(BARE);
    expect(await styled('color:red} div{position:fixed')).toBe('<div style="color:red">x</div>');
    expect(await styled('color:red;{position:fixed}')).not.toContain('position');
  });

  it('removes active content, classes and ids', async () => {
    const out = await sanitizeFooter('<style>p{position:fixed}</style><script>a()</script><iframe src="https://a.ch">i</iframe><form action="https://a.ch"><input></form>'
      + '<p class="c" id="i" onclick="a()">x</p><!-- c -->');
    expect(out).toBe('<p>x</p>');
  });

  // the footer renderer wraps the result in a <section>, which a footer must not be able to close
  it('removes <section> and </section>', async () => {
    expect(await sanitizeFooter('</section><section style="color:red"><p>x</p></section></section>')).toBe('<p>x</p>');
  });

  it.each(['http://a.ch/x.png', 'data:image/png;base64,AAAA', '//a.ch/x.png', '/x.png', 'x.png', '\\\\a.ch\\x.png', 'https:x.png'])('removes the image source %s', async (src) => {
    expect(await sanitizeFooter(`<img src="${src}">`)).not.toContain('src=');
  });

  it('keeps an https image', async () => {
    expect(await sanitizeFooter('<img src="https://a.ch/x.png" alt="x">')).toContain('src="https://a.ch/x.png"');
  });

  it.each(['https://a.ch', 'mailto:a@b.ch', 'tel:+41441234567'])('keeps the link %s', async (href) => {
    expect(await sanitizeFooter(`<a href="${href}">x</a>`)).toContain(`href="${href}"`);
  });

  it.each(['javascript:alert(1)', 'jav&#9;ascript:alert(1)', 'http://a.ch', '//a.ch', '/auth/login', 'data:text/html,x'])('removes the link %s', async (href) => {
    expect(await sanitizeFooter(`<a href="${href}">x</a>`)).toBe('<a>x</a>');
  });
});
