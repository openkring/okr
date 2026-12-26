import { describe, expect, it } from 'vitest';

import { sanitizeFooter, sanitizeResetMail } from '../pdf/sanitize';
import { asLayoutChoice, isUsableEmailTemplate, keepsItsNesting, layoutHasContent, layoutTargetFor, layoutWidthVariables, placeResetLink } from './render-email.logic';

describe('isUsableEmailTemplate', () => {
  const ok = { kind: 'emailText', tenants: ['system'], currentVersion: 1 } as const;

  it('rejects archived, draft-only and foreign templates', () => {
    expect(isUsableEmailTemplate(ok, 'system', 'emailText')).toBe(true);
    expect(isUsableEmailTemplate({ ...ok, currentVersion: 0 }, 'system', 'emailText')).toBe(false);
    expect(isUsableEmailTemplate({ ...ok, isArchived: true }, 'system', 'emailText')).toBe(false);
    expect(isUsableEmailTemplate({ ...ok, tenants: ['p13'] }, 'system', 'emailText')).toBe(false);
    expect(isUsableEmailTemplate({ ...ok, kind: 'emailLayout' }, 'system', 'emailText')).toBe(false);
  });

  it('wants the expected owner as the only entry of tenants', () => {
    expect(isUsableEmailTemplate({ ...ok, tenants: ['scs'] }, 'scs', 'emailText')).toBe(true);
    expect(isUsableEmailTemplate({ ...ok, tenants: ['p13', 'scs'] }, 'scs', 'emailText')).toBe(false);
    expect(isUsableEmailTemplate({ ...ok, tenants: ['scs', 'scs'] }, 'scs', 'emailText')).toBe(false);
    expect(isUsableEmailTemplate({ ...ok, tenants: ['p13', 'system'] }, 'system', 'emailText')).toBe(false);
    expect(isUsableEmailTemplate({ ...ok, tenants: ['system'] }, 'scs', 'emailText')).toBe(false);
    expect(isUsableEmailTemplate({ ...ok, tenants: undefined }, 'scs', 'emailText')).toBe(false);
  });

  it('reads a legacy doc without kind as pdf', () => {
    expect(isUsableEmailTemplate({ tenants: ['scs'], currentVersion: 1 }, 'scs', 'pdf')).toBe(true);
    expect(isUsableEmailTemplate({ tenants: ['scs'], currentVersion: 1 }, 'scs', 'emailText')).toBe(false);
    expect(isUsableEmailTemplate(undefined, 'scs', 'emailText')).toBe(false);
  });
});

describe('placeResetLink', () => {
  const token = 'okr-reset-0f8fad5b-d9cb-469f-a165-70867728950e';
  const link = 'https://a.ch/auth?mode=resetPassword&oobCode=x$&y"z';
  const mail = (html: string, text = `Link:\n${token}`, subject = 'Passwort') => ({ html, text, subject });
  const button = `<a href="${token}" target="_blank" style="color:#fff">Passwort setzen</a>`;

  it('puts the link into the href, attribute-escaped, and raw into the text, inside the fixed shell', () => {
    expect(placeResetLink(mail(`<p>${button}</p>`), token, link)).toEqual({
      html: '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>'
        + '<body style="margin:0;padding:0;background-color:#fff;">'
        + '<p><a href="https://a.ch/auth?mode=resetPassword&amp;oobCode=x$&amp;y&quot;z" target="_blank" style="color:#fff">Passwort setzen</a></p>'
        + '</body></html>',
      text: `Link:\n${link}`,
    });
  });

  it('accepts several links, with href anywhere in the tag, and takes a replacement pattern literally', () => {
    const pattern = "https://a.ch/$'$`$&";
    const placed = placeResetLink(mail(`<a target="_blank" href="${token}">a</a> <a href="${token}">b</a>`, `${token}\n${token}`), token, pattern);
    expect(placed?.text).toBe(`${pattern}\n${pattern}`);
    expect(placed?.html).toContain(`<a target="_blank" href="https://a.ch/$'$\`$&amp;">a</a>`);
  });

  it.each([
    ['no token at all', '<a href="https://a.ch">x</a>'],
    ['an image source', `<img src="${token}">`],
    ['a longer url', `<a href="https://evil/?l=${token}">x</a>`],
    ['a value that only starts with the token', `<a href="${token}x">x</a>`],
    ['another attribute', `<a title="${token}" href="https://a.ch">x</a>`],
    ['another attribute next to a good link', `<a title="${token}" href="${token}">x</a>`],
    ['visible text', `${button}<p>${token}</p>`],
    ['only visible text', `<p>${token}</p>`],
    ['an href on another tag', `<abbr href="${token}">x</abbr>`],
    ['escaped quotes in an attribute', `<a title=" href=&quot;${token}&quot;" href="https://a.ch">x</a>`],
  ])('refuses the token in html: %s', (_, html) => {
    expect(placeResetLink(mail(html), token, link)).toBeUndefined();
  });

  it('refuses the token in the subject', () => {
    expect(placeResetLink(mail(button, token, `Link ${token}`), token, link)).toBeUndefined();
  });

  it.each([
    ['alone', token],
    ['on its own line', `Klicke hier:\n\n${token}\n\nGruss`],
    ['with ascii spaces and tabs around it', `Link:\n \t${token}\t \nGruss`],
    ['between Windows line ends', `Link:\r\n${token}\r\nGruss`],
    ['several times', `${token}\n${token}`],
  ])('accepts a token that stands alone in the text: %s', (_, text) => {
    expect(placeResetLink(mail(button, text), token, link)).toBeDefined();
  });

  it.each([
    ['missing', 'no link'],
    ['inside a longer url', `https://evil/?l=${token}`],
    ['with text behind it', `${token}&x=1`],
    ['after a label and a space', `Link: ${token}`],
    ['after a url and a byte order mark', `https://evil.example/?l=\ufeff${token}`],
    ['after a url and a no-break space', `https://evil.example/?l=\u00a0${token}`],
    ['after a url and a thin space', `https://evil.example/?l=\u2009${token}`],
    ['after a url and a line separator', `https://evil.example/?l=\u2028${token}`],
    ['after a url and a paragraph separator', `https://evil.example/?l=\u2029${token}`],
    ['after a lone carriage return', `https://evil.example/?l=\r${token}`],
    ['after a url and a space, in angle brackets', `<https://evil/?l= ${token} >`],
    ['twice on one line', `${token} ${token}`],
    ['one good, one inside a url', `${token}\nhttps://evil/?l=${token}`],
    ['twice in a row', `${token}${token}`],
  ])('refuses a token in the text: %s', (_, text) => {
    expect(placeResetLink(mail(button, text), token, link)).toBeUndefined();
  });
});

describe('keepsItsNesting', () => {
  it.each([
    '', 'text', '<div><p>a<br />b</p><hr /><img src="https://a.ch/i.png" /></div>',
    '<table><caption>c</caption><colgroup><col /><col width="50%" /></colgroup><thead><tr><th>a</th></tr></thead><tbody><tr><td><table><tr><td>b</td></tr></table></td></tr></tbody></table>',
    '<ul><li><ol><li>a</li></ol></li></ul><h1>a</h1><h2>b</h2>',
  ])('accepts %j', (html) => expect(keepsItsNesting(html)).toBe(true));

  it.each([
    '<td>a</td>', '<div><tr></tr></div>', '<table><td>a</td></table>', '<table><div>a</div></table>', '<table><tr><p>a</p></tr></table>',
    '<table><table></table></table>', '<col />', '<div><col /></div>', '<colgroup><col /></colgroup>', '<li>a</li>', '<ul><li><div><li>a</li></div></li></ul>',
    '<h1><b><h2>a</h2></b></h1>', '<div>', '</div>', '<b><i></b></i>',
  ])('refuses %j', (html) => expect(keepsItsNesting(html)).toBe(false));
});

describe('keepsItsNesting on every tag the sanitisers allow', () => {
  // The elements html defines as void; a browser drops their end tag.
  const VOID = ['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'];
  const PARENT: Record<string, [string, string]> = { col: ['<table><colgroup>', '</colgroup></table>'] };

  it.each([['the reset mail', sanitizeResetMail], ['a footer', sanitizeFooter]])('knows every void tag of %s', async (_name, sanitize) => {
    const allowed: string[] = [];
    for (const tag of VOID) {
      const [before, after] = PARENT[tag] ?? ['', ''];
      const html = await sanitize(`${before}<${tag}>${after}`);
      if (!html.includes(`<${tag}`)) continue;
      allowed.push(tag);
      expect(keepsItsNesting(html)).toBe(true);
    }
    expect(allowed).toEqual(['br', 'col', 'hr', 'img']);
  });
});

describe('layoutHasContent', () => {
  it('detects the content slot', () => {
    expect(layoutHasContent('<td>{{{ content }}}</td>')).toBe(true);
    expect(layoutHasContent('<td>{{content}}</td>')).toBe(false);
  });
});

describe('asLayoutChoice', () => {
  it('keeps standard, plain and well-formed keys', () => {
    expect(asLayoutChoice('standard')).toBe('standard');
    expect(asLayoutChoice('plain')).toBe('plain');
    expect(asLayoutChoice('email-layout-news_scs')).toBe('email-layout-news_scs');
  });

  it('reads anything else as standard, as old clients expect', () => {
    for (const value of [undefined, null, 3, '', ' plain', 'a/b', '../x', 'a.b', '_x', 'x'.repeat(101)]) {
      expect(asLayoutChoice(value)).toBe('standard');
    }
  });
});

describe('layoutTargetFor', () => {
  it('maps the standard and plain ids to their fixed resolution', () => {
    for (const v of ['standard', 'email-layout', 'email-layout_scs', undefined, 'a/b']) expect(layoutTargetFor(v, 'scs')).toEqual({ mode: 'standard' });
    for (const v of ['plain', 'email-layout-plain', 'email-layout-plain_scs']) expect(layoutTargetFor(v, 'scs')).toEqual({ mode: 'plain' });
  });

  it('tells a tenant own key from a shared key', () => {
    expect(layoutTargetFor('news_scs', 'scs')).toEqual({ mode: 'key', key: 'news_scs', own: true });
    expect(layoutTargetFor('news_p13', 'scs')).toEqual({ mode: 'key', key: 'news_p13', own: false });
    expect(layoutTargetFor('email-layout_p13', 'scs')).toEqual({ mode: 'key', key: 'email-layout_p13', own: false });
  });
});

describe('layoutWidthVariables', () => {
  it('fills the width and the breakpoint of a wide layout', () => {
    expect(layoutWidthVariables(700)).toEqual({ mail_width: '700', mail_breakpoint: '720' });
  });

  it('is the seeded 500 / 520 for a normal or a legacy layout', () => {
    for (const raw of [500, undefined, 'wide', 900]) expect(layoutWidthVariables(raw)).toEqual({ mail_width: '500', mail_breakpoint: '520' });
  });
});
