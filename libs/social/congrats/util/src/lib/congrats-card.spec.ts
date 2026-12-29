import { describe, expect, it } from 'vitest';

import { CONGRATS_DESIGNS, CongratsModel } from '@okr/shared-models';

import { buildCardHtml, cardTextHtml, isCardLink } from './congrats-card';
import { CARD_RUNTIME } from './congrats-card.runtime';

const labels = { open: 'Open', from: 'From', sound: 'Sound', picture: 'Picture' };
const card = (o: Partial<CongratsModel> = {}): CongratsModel => Object.assign(new CongratsModel('t1'), { title: 'Hi', text: 'Text', authorName: 'A', recipientName: 'R' }, o);
const parse = (html: string): Document => new DOMParser().parseFromString(html, 'text/html');

describe('cardTextHtml', () => {
  it('makes paragraphs and line breaks', () => expect(cardTextHtml('a\nb\n\nc')).toBe('<p>a<br>b</p><p>c</p>'));
  it('links web addresses without the closing punctuation', () =>
    expect(cardTextHtml('see https://example.com/x.')).toContain('href="https://example.com/x" target="_blank" rel="noopener noreferrer">https://example.com/x</a>.'));
  it('escapes markup', () => expect(cardTextHtml('<img src=x onerror=alert(1)>')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>'));
  it('is empty for an empty text', () => expect(cardTextHtml('  ')).toBe(''));
});

describe('isCardLink', () => {
  it('accepts https only', () => {
    expect(isCardLink('https://example.com')).toBe(true);
    for (const url of ['http://example.com', 'javascript:alert(1)', 'data:text/html,x', '', 'https://a"b']) expect(isCardLink(url)).toBe(false);
  });
});

describe('buildCardHtml', () => {
  it('shows title, text and author, and hides the card behind the envelope', () => {
    const doc = parse(buildCardHtml(card(), labels));
    expect(doc.querySelector('h1')?.getAttribute('aria-label')).toBe('Hi');
    expect(doc.querySelector('h1')?.textContent).toBe('Hi');
    expect(doc.querySelector('#card')?.hasAttribute('hidden')).toBe(true);
    expect(doc.querySelector('.from')?.textContent).toBe('From A');
  });

  it('lets no field of the author become markup', () => {
    const evil = '"><script>alert(1)</script><img src=x onerror=alert(1)>';
    const doc = parse(buildCardHtml(card({
      title: evil, text: evil, authorName: evil, recipientName: evil, linkUrl: 'https://example.com', linkLabel: evil,
      design: evil as never, sound: '</script><script>alert(1)</script>' as never,
    }), labels));
    expect(doc.querySelectorAll('script')).toHaveLength(1);
    expect(doc.querySelectorAll('img')).toHaveLength(0);
    expect(doc.querySelectorAll('[onerror]')).toHaveLength(0);
  });

  it('shows the link button only for a web address', () => {
    expect(parse(buildCardHtml(card({ linkUrl: 'https://example.com', linkLabel: 'Go' }), labels)).querySelector('a.button')?.textContent).toBe('Go');
    expect(parse(buildCardHtml(card({ linkUrl: 'javascript:alert(1)' }), labels)).querySelector('a.button')).toBeNull();
  });

  it('runs an animation in a sandbox without access to the card', () => {
    const html = '<p title="x">&amp; <script>parent.document</script></p>';
    const frame = parse(buildCardHtml(card(), labels, { kind: 'animation', html })).querySelector('iframe');
    expect(frame?.getAttribute('data-html')).toBe(html);
    expect(frame?.getAttribute('sandbox')).not.toContain('allow-same-origin');
  });

  it('has a script that parses, with every design known to it', () => {
    expect(() => new Function(CARD_RUNTIME)).not.toThrow();
    for (const design of CONGRATS_DESIGNS) {
      if (design !== 'none') expect(CARD_RUNTIME).toContain(`'${design}'`);
      expect(buildCardHtml(card({ design }), labels)).toContain(`"design":"${design}"`);
    }
  });
});
