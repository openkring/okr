import { describe, expect, it } from 'vitest';

import { articleBlocks, enrichFromFacts, fixedFollowUp, timelineSummary } from './fallback.util';
import { FOLLOW_UP_KINDS, type FollowUpKind } from './prompts';

describe('timelineSummary', () => {
  it('lists the latest entries with date and kind', () => {
    expect(timelineSummary([{ date: '20261210101500', kind: 'call', text: 'Interesse am Kalender' }]))
      .toBe('Letzte Einträge:\n10.12.2026, Anruf: Interesse am Kalender');
    expect(timelineSummary([])).toBe('Es gibt noch keine Einträge.');
  });

  it('names the kinds, and an unknown one «Eintrag», also a word of Object', () => {
    const lines = timelineSummary(['call', 'mail', 'demo', 'note', 'system', 'zzz', '', 'constructor', 'toString'].map((kind) => ({ date: '20261210101500', kind, text: 't' })))
      .split('\n').slice(1);
    // five entries only
    expect(lines).toEqual(['Anruf', 'E-Mail', 'Demo', 'Notiz', 'System'].map((k) => `10.12.2026, ${k}: t`));
    const rest = timelineSummary([{ date: '20261210101500', kind: 'constructor', text: 't' }, { date: '20261210101500', kind: '', text: 't' }, { date: '20261210101500', kind: 'toString', text: 't' }]);
    expect(rest.split('\n').slice(1)).toEqual(['10.12.2026, Eintrag: t', '10.12.2026, Eintrag: t', '10.12.2026, Eintrag: t']);
  });

  it('keeps the order delivered, makes an entry one line and cuts its text at 500 characters', () => {
    const out = timelineSummary([
      { date: '20261211000000', kind: 'note', text: 'neu\nzweite  Zeile\r\nund mehr' },
      { date: '20261201000000', kind: 'note', text: 'x'.repeat(600) },
    ]).split('\n');
    expect(out).toEqual(['Letzte Einträge:', '11.12.2026, Notiz: neu zweite Zeile und mehr', `01.12.2026, Notiz: ${'x'.repeat(500)}`]);
  });

  it('survives a date it cannot read and an empty text', () => {
    expect(timelineSummary([{ date: 'gestern', kind: 'call', text: '' }, { date: '', kind: 'mail', text: 'a' }]).split('\n').slice(1))
      .toEqual(['Anruf', 'E-Mail: a']);
  });
});

describe('fixedFollowUp', () => {
  it('greets by name, or neutrally without one', () => {
    expect(fixedFollowUp('after-demo', 'Anna Muster').body).toContain('<p>Guten Tag Anna Muster</p>');
    expect(fixedFollowUp('reminder', '').body).toContain('<p>Guten Tag</p>');
    expect(fixedFollowUp('reminder', '  \n ').body).toContain('<p>Guten Tag</p>');
  });

  it('escapes the name once and keeps it on one line', () => {
    expect(fixedFollowUp('after-call', '<b>&').body).toContain('<p>Guten Tag &lt;b&gt;&amp;</p>');
    expect(fixedFollowUp('after-call', 'Anna\n\nMuster').body).toContain('<p>Guten Tag Anna Muster</p>');
  });

  it.each(FOLLOW_UP_KINDS as FollowUpKind[])('%s: both fields filled, formal, no exclamation mark, no price, signed «Kring»', (kind) => {
    const draft = fixedFollowUp(kind, 'Anna');
    expect(draft.subject.trim()).not.toBe('');
    expect(draft.body).toMatch(/Freundliche Grüsse<br>Kring<\/p>$/);
    const text = `${draft.subject} ${draft.body}`;
    expect(text).not.toContain('!');
    expect(text).not.toMatch(/CHF|Fr\.|\d/);
    expect(text).not.toMatch(/\b(du|dir|dein)\b/i);
    expect(text).not.toContain('ß');
    expect(draft.body).toMatch(/Sie|Ihr/);
  });

  it('differs per kind', () => {
    const bodies = FOLLOW_UP_KINDS.map((k) => fixedFollowUp(k, 'A').body);
    expect(new Set(bodies).size).toBe(3);
  });
});

describe('enrichFromFacts', () => {
  const facts = { name: 'Ruderclub Muster', city: 'Stäfa', email: 'Info@Muster.ch', phone: '+41 44 111 22 33', description: 'Wir rudern.' };

  it('takes name, city, e-mail and phone, and the url as website', () => {
    expect(enrichFromFacts(facts, 'https://muster.ch/')).toEqual({
      fields: { name: 'Ruderclub Muster', city: 'Stäfa', website: 'https://muster.ch/' }, email: 'info@muster.ch', phone: '+41 44 111 22 33',
    });
  });

  it('keeps only a valid e-mail and phone (the checks of parseEnrichResponse)', () => {
    expect(enrichFromFacts({ ...facts, email: 'kein mail', phone: '12345' }, 'https://m.ch/')).toEqual({ fields: { name: 'Ruderclub Muster', city: 'Stäfa', website: 'https://m.ch/' } });
  });

  it('leaves out what is unknown, and sets no segment or size', () => {
    expect(enrichFromFacts({ name: '', city: '', email: '', phone: '', description: '' }, 'https://m.ch/')).toEqual({ fields: { website: 'https://m.ch/' } });
  });
});

describe('articleBlocks', () => {
  const article = (over: object = {}) => ({ title: 'Neue Agenda', text: 'Die Agenda kann jetzt Kurse.', url: 'https://kring.ch/news-artikel?slug=a1', ...over });

  it('one block per article: title, the beginning, link', () => {
    expect(articleBlocks([article()], '')).toEqual({
      subject: 'Neue Agenda',
      blocks: [{ title: 'Neue Agenda', html: '<p>Die Agenda kann jetzt Kurse.</p><p><a href="https://kring.ch/news-artikel?slug=a1">Zum Artikel</a></p>' }],
    });
  });

  it('several articles: a neutral subject, the hint is not used', () => {
    const draft = articleBlocks([article(), article({ title: 'Logbuch' })], 'Sommerpause');
    expect(draft.subject).toBe('Neues von Kring');
    expect(draft.blocks.map((b) => b.title)).toEqual(['Neue Agenda', 'Logbuch']);
  });

  it('an only article without a title gets the neutral subject', () => {
    expect(articleBlocks([article({ title: '' })], 'x').subject).toBe('Neues von Kring');
  });

  it('cuts the beginning at 300 characters at a word end, with « …», on one line', () => {
    const text = `${'wort '.repeat(80)}\nund noch mehr`;
    const html = articleBlocks([article({ text, url: '' })], '').blocks[0].html;
    const shown = html.replace(/^<p>|<\/p>$/g, '');
    expect(shown.endsWith(' …')).toBe(true);
    expect(shown.length).toBeLessThanOrEqual(302);
    expect(shown.slice(0, -2)).toMatch(/wort$/);
    expect(shown).not.toContain('<br>');
    // a text of exactly 300 stays whole
    expect(articleBlocks([article({ text: 'a'.repeat(300), url: '' })], '').blocks[0].html).toBe(`<p>${'a'.repeat(300)}</p>`);
    // one long word is cut at 300
    expect(articleBlocks([article({ text: 'a'.repeat(400), url: '' })], '').blocks[0].html).toBe(`<p>${'a'.repeat(300)} …</p>`);
  });

  it('escapes title text and link, and links only http(s) addresses', () => {
    const b = articleBlocks([article({ text: '<b>&', url: 'https://x.ch/?a="1"&b=<2>' })], '').blocks[0].html;
    expect(b).toBe('<p>&lt;b&gt;&amp;</p><p><a href="https://x.ch/?a=&quot;1&quot;&amp;b=&lt;2&gt;">Zum Artikel</a></p>');
    for (const url of ['', 'javascript:alert(1)', 'ftp://x.ch', '/news?slug=a']) {
      expect(articleBlocks([article({ url })], '').blocks[0].html).not.toContain('<a');
    }
  });

  it('a block without a beginning keeps its link', () => {
    expect(articleBlocks([article({ text: '' })], '').blocks[0].html).toBe('<p><a href="https://kring.ch/news-artikel?slug=a1">Zum Artikel</a></p>');
  });

  it('only a hint: the hint is the subject (cut at 200, one line), no blocks', () => {
    expect(articleBlocks([], 'Sommerpause\nbis August')).toEqual({ subject: 'Sommerpause bis August', blocks: [] });
    expect(articleBlocks([], 'h'.repeat(300)).subject).toBe('h'.repeat(200));
  });
});
