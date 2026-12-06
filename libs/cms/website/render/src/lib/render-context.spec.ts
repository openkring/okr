import type { WebsiteModel, WebsiteNode } from '@okr/shared-models';

import { navItems } from './render-context';

const site = { homePageKey: 'scsw_home' } as unknown as WebsiteModel;
const menu = (id: string, extra: Partial<WebsiteNode> = {}): WebsiteNode =>
  ({ id, type: 'menu', label: id, children: [{ id: `${id}-p`, type: 'page', label: 'p', slug: `${id}-p`, pageKey: `k-${id}` }], ...extra });

describe('navItems', () => {
  it('skips a hidden node and its children', () => {
    const nodes = [menu('m1', { hidden: true }), menu('m2'), { id: 'x', type: 'page', label: 'x', slug: 'x', pageKey: 'k-x', hidden: true } as WebsiteNode];
    const items = navItems(nodes, site, 'de', '');
    expect(items.map((i) => i.id)).toEqual(['m2']);
    expect(items[0].children).toHaveLength(1);
  });

  it('gives a menu with its own link that url, in the render language', () => {
    const [de] = navItems([menu('m', { url: '/termine' })], site, 'de', '');
    const [en] = navItems([menu('m', { url: ' /termine ' })], site, 'en', '');
    expect(de.url).toBe('/termine');
    expect(en.url).toBe('/en/termine');
    expect(en.children[0].url).toBe('/en/m-p');
  });

  it('leaves a menu without a link, with an empty one or with an unsafe one without url', () => {
    for (const url of [undefined, '', '   ', 'javascript:alert(1)', '//evil.com']) {
      expect(navItems([menu('m', { url })], site, 'de', '')[0].url).toBe('');
    }
  });

  it('marks https links to another site as external, own-site and page links not', () => {
    const own = { homePageKey: 'scsw_home', domain: 'https://www.seeclub.org' } as unknown as WebsiteModel;
    const nodes: WebsiteNode[] = [
      { id: 'ig', type: 'link', label: 'Diamond Row', url: 'https://www.instagram.com/teamdiamondrow/' },
      { id: 'cta', type: 'link', label: 'Mitgliederbereich', url: 'https://seeclub.org/', style: 'button' },
      { id: 'n', type: 'link', label: 'News', url: '/news' },
      { id: 'p', type: 'page', label: 'p', slug: 'p', pageKey: 'k' },
    ];
    expect(navItems(nodes, own, 'en', '').map((i) => i.external)).toEqual([true, false, false, false]);
    expect(navItems(nodes, own, 'en', '')[0].url).toBe('https://www.instagram.com/teamdiamondrow/');
  });
});
