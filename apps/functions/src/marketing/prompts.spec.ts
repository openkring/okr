import { describe, expect, it } from 'vitest';
import { HttpsError } from 'firebase-functions/v2/https';
import { ProspectModel } from '@okr/shared-models';

import {
  articleSource, buildEnrichPrompt, buildFollowUpPrompt, buildNewsletterPrompt, buildSummaryPrompt, paragraphsToHtml, parseEnrichResponse,
  parseFollowUpResponse, parseNewsletterResponse, stripContactData, type TimelineEntry,
} from './prompts';
import { pricingTable } from './marketing-facts';

function prospect(patch: Partial<ProspectModel> = {}): ProspectModel {
  return Object.assign(new ProspectModel('kring'), {
    okey: 'p1',
    name: 'Ruderclub Muster',
    segment: 'club',
    contactName: 'Anna Muster',
    notes: 'Schreib an anna.muster@example.ch oder ruf an: 079 123 45 67. Demo am 12.12.2026.',
    city: 'Stäfa',
    ...patch,
  });
}

const TIMELINE: TimelineEntry[] = [
  { date: '20261201100000', kind: 'call', text: 'Telefoniert, sie will die Preise. Kopie an kassier@muster.ch' },
  { date: '20261120090000', kind: 'system', text: 'Stufe: Neu → Kontaktiert' },
];

describe('stripContactData', () => {
  it('removes e-mail addresses and phone numbers but keeps dates', () => {
    const out = stripContactData('Mail: a.b@c.ch, Tel +41 79 123 45 67, Termin 12.12.2026 und 2026-12-01');
    expect(out).not.toContain('a.b@c.ch');
    expect(out).not.toContain('79 123 45 67');
    expect(out).toContain('12.12.2026');
    expect(out).toContain('2026-12-01');
  });
});

describe('buildSummaryPrompt', () => {
  it('names the contact person and carries no e-mail or phone from notes or timeline', () => {
    const prompt = buildSummaryPrompt(prospect(), TIMELINE);
    expect(prompt).toContain('Anna Muster');
    expect(prompt).toContain('Ruderclub Muster');
    expect(prompt).not.toContain('anna.muster@example.ch');
    expect(prompt).not.toContain('kassier@muster.ch');
    expect(prompt).not.toContain('079 123 45 67');
    expect(prompt).not.toMatch(/\S+@\S+/);
    expect(prompt).toContain('Telefoniert, sie will die Preise.');
  });
});

describe('contact data in name, tags and source', () => {
  it('is stripped too', () => {
    const prompt = buildSummaryPrompt(prospect({ name: 'Club info@club.ch', tags: 'tel 044 111 22 33', source: 'mail von x@y.ch' }), []);
    expect(prompt).not.toMatch(/\S+@\S+/);
    expect(prompt).not.toContain('044 111 22 33');
  });
});

describe('buildFollowUpPrompt', () => {
  it('uses «Sie» for a kmu prospect', () => {
    const prompt = buildFollowUpPrompt(prospect({ segment: 'kmu' }), [], 'after-demo');
    expect(prompt).toContain('«Sie»');
    expect(prompt).not.toContain('«du»');
  });

  it('uses «du» for a club prospect', () => {
    const prompt = buildFollowUpPrompt(prospect({ segment: 'club' }), [], 'after-call');
    expect(prompt).toContain('«du»');
    expect(prompt).not.toContain('«Sie»');
  });

  it('includes the price table of marketing-facts', () => {
    const prompt = buildFollowUpPrompt(prospect(), TIMELINE, 'reminder');
    expect(prompt).toContain(pricingTable());
    expect(prompt).toContain('KringXXS');
    expect(prompt).toContain('CHF 79');
  });

  it('strips contact data from the hint too', () => {
    const prompt = buildFollowUpPrompt(prospect(), [], 'reminder', 'Antwort an x@y.ch schicken');
    expect(prompt).not.toContain('x@y.ch');
    expect(prompt).toContain('Antwort an');
  });
});

describe('buildEnrichPrompt', () => {
  it('carries the page text and no e-mail from the prospect record', () => {
    const prompt = buildEnrichPrompt(prospect(), [{ url: 'https://verein.ch/', text: 'Willkommen beim Ruderclub' }]);
    expect(prompt).toContain('Willkommen beim Ruderclub');
    expect(prompt).not.toContain('anna.muster@example.ch');
  });
});

describe('parseFollowUpResponse', () => {
  it('turns the paragraphs into escaped html', () => {
    const res = parseFollowUpResponse(JSON.stringify({ subject: ' Danke ', body: 'Hallo Anna\n\nDanke für <das> Gespräch.' }));
    expect(res).toEqual({ subject: 'Danke', body: '<p>Hallo Anna</p><p>Danke für &lt;das&gt; Gespräch.</p>' });
  });

  it('refuses invalid json with a plain internal error', () => {
    expect(() => parseFollowUpResponse('not json')).toThrow(HttpsError);
    try {
      parseFollowUpResponse('{"subject": 1}');
    } catch (err) {
      expect((err as HttpsError).code).toBe('internal');
    }
  });
});

describe('paragraphsToHtml', () => {
  it('keeps single line breaks as <br>', () => {
    expect(paragraphsToHtml('a\nb')).toBe('<p>a<br>b</p>');
  });
});

describe('parseEnrichResponse', () => {
  it('keeps known fields, drops an unknown segment and an invalid e-mail', () => {
    const res = parseEnrichResponse(
      JSON.stringify({ name: 'Ruderclub X', segment: 'yacht', city: 'Meilen', orgSize: '', email: 'nope', phone: '044 123 45 67' }),
      'https://rcx.ch/',
    );
    expect(res).toEqual({ fields: { name: 'Ruderclub X', city: 'Meilen', website: 'https://rcx.ch/' }, phone: '044 123 45 67' });
  });

  it('accepts a valid segment and e-mail', () => {
    const res = parseEnrichResponse(JSON.stringify({ segment: 'coop', email: 'info@coop.ch' }), 'https://coop.ch/');
    expect(res.fields.segment).toBe('coop');
    expect(res.email).toBe('info@coop.ch');
  });

  it('refuses invalid json', () => {
    expect(() => parseEnrichResponse('{', 'https://x.ch/')).toThrow(HttpsError);
  });
});

describe('articleSource', () => {
  it('reads the title and the text of a classic and of a block article, without markup', () => {
    expect(articleSource({ title: 'A', content: { htmlContent: '<p>Eins &amp; <b>zwei</b></p>' } })).toEqual({ title: 'A', text: 'Eins & zwei', url: '' });
    const blocks = articleSource({
      title: 'B', subTitle: 'Sub', content: { htmlContent: '' },
      properties: { blocks: [
        { type: 'text', html: '<p>Text</p>' },
        { type: 'callout', html: '<p>Hinweis</p>' },
        { type: 'columns', columns: [{ size: 6, blocks: [{ type: 'text', html: '<p>Links</p>' }] }] },
        { type: 'image', image: {} },
      ] },
    });
    expect(blocks.title).toBe('B');
    expect(blocks.text).toBe('Sub\nText\nHinweis\nLinks');
  });
});

describe('buildNewsletterPrompt', () => {
  const articles = [{ title: 'Neue Agenda', text: 'Kurse sind da. Schreib an hallo@kring.ch oder ruf 044 123 45 67 an.', url: '' }];

  it('carries the article texts, the hint and the prices, without contact data', () => {
    const prompt = buildNewsletterPrompt(articles, 'Fokus auf Vereine, Kopie an chef@kring.ch', 'Kring News');
    expect(prompt).toContain('Neue Agenda');
    expect(prompt).toContain('Kurse sind da.');
    expect(prompt).toContain('Fokus auf Vereine');
    expect(prompt).toContain('Kring News');
    expect(prompt).toContain(pricingTable());
    expect(prompt).not.toMatch(/\S+@\S+/);
    expect(prompt).not.toContain('044 123 45 67');
  });

  it('works with a hint alone', () => {
    const prompt = buildNewsletterPrompt([], 'Sommerpause');
    expect(prompt).toContain('Sommerpause');
  });
});

describe('parseNewsletterResponse', () => {
  it('turns every block body into escaped html', () => {
    const res = parseNewsletterResponse(JSON.stringify({ subject: ' Neu ', blocks: [{ title: ' A ', body: 'x <y>\n\nz' }, { title: '', body: '' }] }));
    expect(res).toEqual({ subject: 'Neu', blocks: [{ title: 'A', html: '<p>x &lt;y&gt;</p><p>z</p>' }] });
  });

  it('refuses a draft without subject or blocks', () => {
    expect(() => parseNewsletterResponse(JSON.stringify({ subject: 'x', blocks: [] }))).toThrow(HttpsError);
    expect(() => parseNewsletterResponse(JSON.stringify({ subject: '', blocks: [{ title: 'a', body: 'b' }] }))).toThrow(HttpsError);
    expect(() => parseNewsletterResponse('nope')).toThrow(HttpsError);
  });
});
