import { describe, expect, it } from 'vitest';

import { validateExtraction } from './extraction.util';
import { toPageContent } from './page-content.util';
import { ruleAnswer, siteFacts } from './rule-answer.util';

const ld = (data: unknown): string => `<script type="application/ld+json">${typeof data === 'string' ? data : JSON.stringify(data)}</script>`;
const site = (body: string, head = '', url = 'https://a.org/') => toPageContent(`<html><head>${head}</head><body>${body}</body></html>`, url);
const validate = (pages: ReturnType<typeof site>[]) => validateExtraction(ruleAnswer(pages), { kind: 'org', pages, movedTo: '', today: '20261217' });
const values = (answer: Record<string, unknown>, channel: string): string[] =>
  (answer['addresses'] as { channel: string; value: string }[]).filter((a) => a.channel === channel).map((a) => a.value);

describe('ruleAnswer: links', () => {
  const pages = [
    site(`<a href="mailto:info@a.org?subject=x">Mail</a><a href="tel:+41441112233">Tel</a>
      <a href="https://www.linkedin.com/company/muster">L</a><a href="https://facebook.com/muster">F</a>
      <a href="https://www.instagram.com/muster/">I</a><a href="https://www.youtube.com/@muster">Y</a>
      <a href="https://x.com/muster">X</a><a href="https://www.tiktok.com/@muster">T</a>`),
    site('<a href="mailto:INFO@a.org">Mail</a><a href="tel:044 111 22 33">Tel</a>', '', 'https://a.org/kontakt'),
  ];
  const answer = ruleAnswer(pages);

  it('takes e-mail and phone links once, even when two pages repeat them', () => {
    expect(values(answer, 'email')).toEqual(['info@a.org']);
    expect(values(answer, 'phone')).toEqual(['+41 44 111 22 33']);
  });
  it('takes the links to the platforms as web addresses (the sixth is cut by the limit of five)', () => {
    expect(values(answer, 'web')).toEqual([
      'https://www.linkedin.com/company/muster', 'https://facebook.com/muster', 'https://www.instagram.com/muster/',
      'https://www.youtube.com/@muster', 'https://x.com/muster',
    ]);
    expect(values(ruleAnswer([site('<a href="https://www.tiktok.com/@muster">T</a>')]), 'web')).toEqual(['https://www.tiktok.com/@muster']);
  });
  it('leaves persons and relations empty and the text to Gemini', () => {
    expect(answer).toMatchObject({ persons: [], work: [], memberships: [], relatives: [], summary: '', date: '' });
  });
  it('survives validateExtraction', () => {
    expect(validate(pages).addresses.map((a) => `${a.channel}:${a.value}`)).toEqual([
      'email:info@a.org', 'phone:+41 44 111 22 33', 'web:https://www.linkedin.com/company/muster', 'web:https://facebook.com/muster',
      'web:https://www.instagram.com/muster/', 'web:https://www.youtube.com/@muster', 'web:https://x.com/muster',
    ]);
  });
  it('gives every recipient of a mailto its own address', () => {
    expect(values(ruleAnswer([site('<a href="mailto:a@a.org,b@a.org;c@a.org">Mail</a>')]), 'email')).toEqual(['a@a.org', 'b@a.org', 'c@a.org']);
  });
});

describe('ruleAnswer: social links', () => {
  const web = (...hrefs: string[]) => values(ruleAnswer([site(hrefs.map((h) => `<a href="${h}">x</a>`).join(''))]), 'web');

  it('matches the host exactly or as a subdomain', () => {
    expect(web('https://ch.linkedin.com/company/a', 'https://notfacebook.com/a', 'https://facebook.com.evil.org/a')).toEqual(['https://ch.linkedin.com/company/a']);
  });
  it.each([
    'https://www.facebook.com/sharer/sharer.php?u=x', 'https://www.linkedin.com/shareArticle?url=x', 'https://x.com/intent/tweet?text=x',
    'https://www.youtube.com/watch?v=1', 'https://www.facebook.com/', 'https://www.facebook.com/login', 'https://x.com/muster/status/1',
    'https://www.instagram.com/p/abc/', 'https://www.facebook.com/muster/posts/12', 'https://www.tiktok.com/@muster/video/9',
    'https://www.facebook.com/photo/?fbid=1', 'https://www.facebook.com/groups/1/permalink/2', 'https://www.facebook.com/events/123',
    'https://www.facebook.com/media/set/?set=a.1', 'https://www.instagram.com/muster/p/ABC/', 'https://www.youtube.com/live/abc',
    'https://www.linkedin.com/pulse/x-y', 'https://www.linkedin.com/cws/share?url=x', 'https://www.linkedin.com/checkpoint/lg/login',
    'https://www.facebook.com/v12.0/dialog/oauth', 'https://www.instagram.com/oauth/authorize', 'https://www.facebook.com/about/privacy',
    'https://www.facebook.com/policy.php', 'https://help.instagram.com/123', 'https://www.linkedin.com/legal/privacy', 'https://developers.facebook.com/docs',
    'https://business.facebook.com/muster', 'https://www.youtube.com/@muster/shorts/abc', 'https://www.linkedin.com/company/muster/posts/x',
    'https://www.facebook.com/muster/photos/123', 'https://www.instagram.com/muster/p/ABC', 'https://www.facebook.com/groups/muster/members/9',
  ])('skips %s', (href) => {
    expect(web(href)).toEqual([]);
  });
  it.each([
    'https://www.facebook.com/muster', 'https://m.facebook.com/muster', 'https://de-ch.linkedin.com/company/muster', 'https://www.facebook.com/groups/ruderclub',
    'https://www.facebook.com/pages/Club/123', 'https://www.facebook.com/p/Club-123', 'https://www.facebook.com/people/Anna/123',
    'https://www.facebook.com/profile.php?id=123', 'https://www.instagram.com/muster/', 'https://x.com/muster', 'https://www.tiktok.com/@muster',
    'https://www.youtube.com/@muster', 'https://www.youtube.com/@muster/videos', 'https://www.youtube.com/channel/UC1', 'https://www.youtube.com/c/muster',
    'https://www.youtube.com/user/muster', 'https://www.linkedin.com/company/muster/about', 'https://www.linkedin.com/in/anna', 'https://www.linkedin.com/school/muster',
    'https://www.linkedin.com/showcase/muster', 'https://www.facebook.com/muster/photos', 'https://www.facebook.com/muster/about/', 'https://www.facebook.com/muster/events',
    'https://www.facebook.com/groups/muster/members', 'https://www.instagram.com/muster/reels/', 'https://x.com/muster/media', 'https://www.linkedin.com/in/anna/de',
    'https://www.linkedin.com/company/muster/mycompany', 'https://www.tiktok.com/@muster/live',
  ])('keeps %s as it stands', (href) => {
    expect(web(href)).toEqual([href]);
  });
  it('does not let policy links fill the slots before the profile', () => {
    expect(web(...Array.from({ length: 6 }, (_, i) => `https://www.facebook.com/policies/${i}`), 'https://www.facebook.com/muster')).toEqual(['https://www.facebook.com/muster']);
  });
});

describe('ruleAnswer: structured data', () => {
  const org = {
    '@context': 'https://schema.org', '@type': 'SportsClub', name: 'Ruderclub Muster', telephone: '+41 44 000 00 00', email: 'mailto:club@a.org',
    address: { '@type': 'PostalAddress', streetAddress: 'Seestrasse 12a', postalCode: '8001', addressLocality: 'Zürich', addressCountry: 'CH' },
    sameAs: ['https://www.facebook.com/muster', 'https://example.com/other'],
  };

  it('reads the postal address with its five fields', () => {
    const answer = ruleAnswer([site('Willkommen', ld(org))]);
    expect(answer['addresses']).toContainEqual({ channel: 'postal', value: '', streetName: 'Seestrasse', streetNumber: '12a', zipCode: '8001', city: 'Zürich', countryCode: 'CH' });
    expect(values(answer, 'email')).toEqual(['club@a.org']);
    expect(values(answer, 'phone')).toEqual(['+41 44 000 00 00']);
    expect(values(answer, 'web')).toEqual(['https://www.facebook.com/muster']);
  });
  it('keeps the address when the page writes the city as an escape', () => {
    const page = site('Willkommen', ld(JSON.stringify(org).replace('Zürich', 'Z\\u00fcrich')));
    const postal = validate([page]).addresses.find((a) => a.channel === 'postal');
    expect(postal).toMatchObject({ city: 'Zürich', zipCode: '8001', streetName: 'Seestrasse', streetNumber: '12a' });
  });
  it('reads arrays, @graph and a list of types', () => {
    const graph = { '@graph': [{ '@type': 'WebSite', name: 'x' }, { '@type': ['Thing', 'LocalBusiness'], name: 'Bar', email: ['a@a.org', 'b@a.org'], contactPoint: [{ '@type': 'ContactPoint', telephone: '044 111 22 33' }] }] };
    const answer = ruleAnswer([site('x', ld(graph) + ld([{ '@type': 'Organization', email: 'c@a.org' }]))]);
    expect(values(answer, 'email')).toEqual(['a@a.org', 'b@a.org', 'c@a.org']);
    expect(values(answer, 'phone')).toEqual(['+41 44 111 22 33']);
  });
  it.each([
    ['a line break', 'Clubhaus\nSeestrasse 12', 'Zürich'],
    ['a line break and Postfach', 'Seestrasse 12\r\nPostfach', 'Zürich'],
    ['quotes', 'Haus "See" 12', 'Zürich'],
    ['a soft hyphen in the city', 'Seestrasse 12', 'Zü\u00adrich'],
  ])('keeps a postal address through validation: %s', (_label, street, city) => {
    const data = { '@type': 'Organization', name: 'Club', address: { '@type': 'PostalAddress', streetAddress: street, postalCode: '8001', addressLocality: city } };
    const postal = validate([site('Willkommen', ld(data))]).addresses.find((a) => a.channel === 'postal');
    expect(postal).toMatchObject({ zipCode: '8001', streetNumber: street.endsWith('Postfach') ? '' : '12' });
    expect(postal?.city).toBe('Zürich');
  });
  it('keeps what a second block beyond the 10,000 character cap says', () => {
    const page = site('x', ld({ '@type': 'WebPage', name: 'x', description: 'y'.repeat(9900) }) + ld(org));
    expect(page.text).not.toContain('club@a.org');
    expect(validate([page]).addresses.map((a) => `${a.channel}:${a.value}`)).toEqual(['postal:', 'email:club@a.org', 'phone:+41 44 000 00 00', 'web:https://www.facebook.com/muster']);
  });
  it('keeps a social link whose address is not plain ASCII', () => {
    const page = site('x', ld({ '@type': 'Organization', name: 'Club', sameAs: 'https://www.linkedin.com/company/ruderclub-zürich' }));
    expect(validate([page]).addresses.map((a) => a.value)).toEqual(['https://www.linkedin.com/company/ruderclub-zürich']);
  });
  it('survives hostile JSON in the validation', () => {
    const deep = '['.repeat(5000) + ']'.repeat(5000);
    const wide = JSON.stringify({ '@type': 'Organization', list: Array.from({ length: 1500 }, (_, i) => `v${i}`) });
    expect(() => validate([site('x', ld(deep) + ld(wide) + ld('{"a":'))])).not.toThrow();
  });
  it('does not read a top-level Person, also not in @graph', () => {
    const person = { '@type': 'Person', name: 'Anna', email: 'anna@a.org', telephone: '044 999 88 77' };
    const page = site('x', `<title>Anna</title>${ld(person)}${ld({ '@graph': [person] })}`);
    expect(ruleAnswer([page])['addresses']).toEqual([]);
    expect(siteFacts([page])).toMatchObject({ email: '', phone: '' });
  });
  it.each(['Event', 'NewsArticle', 'Product', 'Place', 'WebPage', 'ImageObject'])('does not take contact values of a %s', (type) => {
    const page = site('x', ld({ '@type': type, name: 'N', email: 'x@a.org', telephone: '044 999 88 77', address: { postalCode: '8000', addressLocality: 'Bern' }, sameAs: 'https://x.com/n' }));
    expect(ruleAnswer([page])['addresses']).toEqual([]);
  });
  it.each(['BookStore', 'Dentist', 'HighSchool', 'PoliticalParty', 'BarOrPub', 'Hospital', 'SportsActivityLocation', 'TravelAgency'])('counts a %s as an organisation', (type) => {
    const named = site('x', ld({ '@type': type, name: 'Haus Muster' }));
    expect(siteFacts([named]).name).toBe('Haus Muster');
    const withMail = site('x', ld({ '@type': type, name: 'Haus Muster', email: 'h@a.org', address: 'Seestrasse 1, 8000 Bern' }));
    expect(values(ruleAnswer([withMail]), 'email')).toEqual(['h@a.org']);
  });
  it('counts a named object of an unknown type with contact data, and an untyped one', () => {
    expect(values(ruleAnswer([site('x', ld({ '@type': 'Zunft', name: 'Zunft Z', email: 'z@a.org' }))]), 'email')).toEqual(['z@a.org']);
    expect(values(ruleAnswer([site('x', ld({ email: 'u@a.org' }))]), 'email')).toEqual(['u@a.org']);
    expect(values(ruleAnswer([site('x', ld({ '@type': 'Zunft', email: 'z@a.org' }))]), 'email')).toEqual([]);
  });
  it('reads a @graph up to 100 objects (one e-mail at position 60), and cuts a mailto at the question mark', () => {
    const graph = Array.from({ length: 60 }, (_, i) => ({ '@type': 'LocalBusiness', name: `B${i}`, ...(i === 59 ? { email: 'last@a.org?subject=1' } : {}) }));
    expect(values(ruleAnswer([site('x', ld({ '@graph': graph }))]), 'email')).toEqual(['last@a.org']);
  });
  it.each([['Organization', 'Place'], ['LocalBusiness', 'Place'], ['Place', 'Organization', 'SportsClub']])('keeps an organisation that is also typed %s', (...types) => {
    const page = site('x', ld({ '@type': types, name: 'Club Muster', email: 'club@a.org' }));
    expect(values(ruleAnswer([page]), 'email')).toEqual(['club@a.org']);
    expect(siteFacts([page]).name).toBe('Club Muster');
  });
  it('does not keep a Person that is also typed as a place of business', () => {
    expect(values(ruleAnswer([site('x', ld({ '@type': ['Person', 'LocalBusiness'], name: 'Anna', email: 'anna@a.org' }))]), 'email')).toEqual([]);
  });
  it.each(['EventVenue', 'EventSeries', 'Park', 'Residence', 'Service', 'MusicEvent', 'OpinionNewsArticle'])('does not take %s with a name and contact data for an organisation', (type) => {
    const page = site('x', ld({ '@type': type, name: 'Halle Z', email: 'h@a.org', telephone: '044 111 22 33' }));
    expect(ruleAnswer([page])['addresses']).toEqual([]);
    expect(siteFacts([page]).name).toBe('');
  });
  it('does not read nested persons', () => {
    const answer = ruleAnswer([site('x', ld({ '@type': 'Organization', name: 'Club', employee: [{ '@type': 'Person', email: 'p@a.org', telephone: '044 999 88 77' }], founder: { email: 'f@a.org' } }))]);
    expect(values(answer, 'email')).toEqual([]);
    expect(values(answer, 'phone')).toEqual([]);
  });
  it('copes with fields of the wrong type', () => {
    const odd = { '@type': 5, name: { a: 1 }, telephone: 12, email: [null, {}, 3], address: ['x', null, { postalCode: 8000, addressLocality: 'Bern', addressCountry: { name: 'Schweiz' } }], contactPoint: 'x', sameAs: [1, null, {}] };
    const answer = ruleAnswer([site('x', ld(odd))]);
    expect(answer['addresses']).toEqual([{ channel: 'postal', value: '', streetName: '', streetNumber: '', zipCode: '8000', city: 'Bern', countryCode: '' }]);
  });
  it('splits streets with the number in front and takes a country object', () => {
    const a = { '@type': 'Organization', address: { streetAddress: '5, rue de Lausanne', postalCode: '1000', addressLocality: 'Lausanne', addressCountry: { '@type': 'Country', name: 'ch' } } };
    expect(ruleAnswer([site('x', ld(a))])['addresses']).toContainEqual(expect.objectContaining({ streetName: 'rue de Lausanne', streetNumber: '5', countryCode: 'CH' }));
  });
  it('ignores broken or cut JSON without an exception', () => {
    const cut = ld(`{"@type":"Organization","email":"a@a.org","description":"${'x'.repeat(12_000)}"}`);
    expect(() => ruleAnswer([site('Text', cut + ld('{nope'))])).not.toThrow();
    expect(ruleAnswer([site('Text', cut)])['addresses']).toEqual([]);
  });
  it('does not stumble over prototype keys', () => {
    const page = site('x', ld('{"__proto__":{"email":"x@a.org"},"@type":"Organization","constructor":{"name":"c"}}'));
    expect(() => ruleAnswer([page])).not.toThrow();
    expect(values(ruleAnswer([page]), 'email')).toEqual([]);
  });
  it('survives deeply nested JSON', () => {
    const deep = '['.repeat(5000) + ']'.repeat(5000);
    expect(() => ruleAnswer([toPageContent(`<head>${ld(deep)}</head>`, 'https://a.org/')])).not.toThrow();
  });
});

describe('ruleAnswer: limits and images', () => {
  it('takes at most five addresses per channel so a board page does not push the rest out', () => {
    const mails = Array.from({ length: 30 }, (_, i) => `<a href="mailto:m${i}@a.org">m</a>`).join('');
    const page = site(`${mails}<a href="https://www.facebook.com/muster">F</a><a href="tel:+41441112233">T</a>`);
    const answer = ruleAnswer([page]);
    expect(values(answer, 'email')).toEqual(['m0@a.org', 'm1@a.org', 'm2@a.org', 'm3@a.org', 'm4@a.org']);
    const result = validate([page]);
    expect(result.addresses.map((a) => a.channel)).toEqual(expect.arrayContaining(['phone', 'web']));
  });
  it('lists logos first, then preview images, and no ordinary pictures', () => {
    const page = site('<img src="/team.jpg" alt="Team"><img src="/img/logo.svg.png" alt=""><img src="/b.png" alt="Unser Logo">',
      '<meta property="og:image" content="/og.png"><link rel="apple-touch-icon" href="/icon.png">');
    expect(ruleAnswer([page])['imageUrls']).toEqual(['https://a.org/img/logo.svg.png', 'https://a.org/b.png', 'https://a.org/og.png', 'https://a.org/icon.png']);
    expect(validate([page]).imageUrls).toHaveLength(3);
  });
});

describe('ruleAnswer: hostile pages', () => {
  it('reads a 2 MB page of unfinished links and long titles in well under a second', () => {
    const html = `<title>${' '.repeat(500_000)}x</title>` + '<a href="mailto:a">[tel:[mailto:</a> '.repeat(40_000) + ld(`{"name":"${' '.repeat(9_000)}"`);
    const started = Date.now();
    const pages = [toPageContent(html, 'https://a.org/')];
    ruleAnswer(pages);
    siteFacts(pages);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe('ruleAnswer: page with many images', () => {
  it('reads 30,000 images quickly', () => {
    const html = Array.from({ length: 30_000 }, (_, i) => `<img src="/i${i}.png" alt="">`).join('');
    const started = Date.now();
    toPageContent(html, 'https://a.org/');
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe('siteFacts', () => {
  const org = { '@type': 'Organization', name: 'Ruderclub Muster', email: 'club@a.org', telephone: '044 000 00 00', address: { '@type': 'PostalAddress', postalCode: '8001', addressLocality: 'Zürich' } };

  it('prefers the schema.org organisation name over the page title', () => {
    const facts = siteFacts([site('x', `<title>Home | Etwas anderes</title><meta name="description" content="Rudern am See">${ld(org)}`)]);
    expect(facts).toEqual({ name: 'Ruderclub Muster', city: 'Zürich', email: 'club@a.org', phone: '+41 44 000 00 00', description: 'Rudern am See' });
  });
  it('takes the first part of the title that is not a generic word', () => {
    expect(siteFacts([site('x', '<title>Ruderclub Muster | Startseite</title>')]).name).toBe('Ruderclub Muster');
    expect(siteFacts([site('x', '<title>Startseite | Ruderclub Muster</title>')]).name).toBe('Ruderclub Muster');
    expect(siteFacts([site('x', '<title>Accueil - Club Muster · Lausanne</title>')]).name).toBe('Club Muster');
    expect(siteFacts([site('x', '<title>Home</title>')]).name).toBe('');
    expect(siteFacts([site('x', "<title>Page d'accueil | Club</title>")]).name).toBe('Club');
    expect(siteFacts([site('x', '<title>Page d’accueil | Club</title>')]).name).toBe('Club');
  });
  it('does not read a Person as an organisation', () => {
    expect(siteFacts([site('x', `<title>Anna</title>${ld({ '@type': 'Person', name: 'Anna Muster' })}`)]).name).toBe('Anna');
  });
  it('lets the first page that knows a value win', () => {
    const facts = siteFacts([site('x', '<title>Verein A</title>'), site('x', `<title>Verein B</title>${ld(org)}`, 'https://a.org/kontakt')]);
    expect(facts).toMatchObject({ name: 'Ruderclub Muster', email: 'club@a.org' });
  });
  it('is empty where nothing is known', () => {
    expect(siteFacts([])).toEqual({ name: '', city: '', email: '', phone: '', description: '' });
  });
});
