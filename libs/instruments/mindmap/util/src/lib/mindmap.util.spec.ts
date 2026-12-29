import { describe, expect, it } from 'vitest';

import { branchColor, textColorOn } from './mindmap.color';
import { createNode } from './mindmap.tree';
import { createMindmap, getMindmapIndex, isMindmapShared, MINDMAP_MAX_NODES, mindmapFits, nameRoot, shareMindmap } from './mindmap.util';
import { isTopicLink, mindmapNodeValidations } from './mindmap-node.validations';
import { mindmapValidations } from './mindmap.validations';

describe('mindmap', () => {
  it('starts with its central topic', () => {
    const mindmap = createMindmap('t1', 'Fest');
    expect(mindmap.tenants).toEqual(['t1']);
    expect(mindmap.nodes).toMatchObject([{ parentKey: '', name: 'Fest' }]);
  });

  it('names an unnamed centre after the map, once', () => {
    const mindmap = { ...createMindmap('t1'), name: 'Fest' };
    const named = nameRoot(mindmap);
    expect(named.nodes[0].name).toBe('Fest');
    expect(nameRoot({ ...named, name: 'Anders' }).nodes[0].name).toBe('Fest');
  });

  it('indexes the name and the topics, but not without end', () => {
    const mindmap = createMindmap('t1', 'Fest');
    mindmap.nodes.push(createNode('x', 'Musik'));
    expect(getMindmapIndex(mindmap)).toContain('Musik');
    mindmap.nodes = Array.from({ length: 900 }, () => createNode('x', 'y'.repeat(100)));
    expect(getMindmapIndex(mindmap).length).toBeLessThan(2100);
  });

  it('refuses a map the database could not hold', () => {
    const list = (count: number, note = ''): ReturnType<typeof createNode>[] =>
      Array.from({ length: count }, () => ({ ...createNode('r', 'x'), note }));
    expect(mindmapFits({ nodes: list(MINDMAP_MAX_NODES) })).toBe('ok');
    expect(mindmapFits({ nodes: list(MINDMAP_MAX_NODES + 1) })).toBe('tooMany');
    expect(mindmapFits({ nodes: list(200, 'x'.repeat(4900)) })).toBe('tooBig');
    expect(mindmapFits({ nodes: list(120, '漢'.repeat(4900)) })).toBe('tooBig'); // counted in bytes, not characters
  });

  it('opens for members and closes with an empty role', () => {
    const shared = shareMindmap(createMindmap('t1'), true, undefined);
    expect(shared.visibility).toBe('registered');
    expect(isMindmapShared(shared)).toBe(true);
    expect(shareMindmap(shared, false, undefined).visibility).toBe('');
  });
});

describe('validations', () => {
  it('accept a new map and check the name length', () => {
    expect(mindmapValidations(createMindmap('t1', 'Fest'), 't1', '').getErrors('name')).toEqual([]);
    expect(mindmapValidations(createMindmap('t1', 'x'.repeat(101)), 't1', '').getErrors('name').length).toBeGreaterThan(0);
  });

  it('accept an empty topic and refuse a script as link', () => {
    expect(mindmapNodeValidations(createNode('r')).isValid()).toBe(true);
    expect(mindmapNodeValidations({ ...createNode('r'), url: 'javascript:alert(1)' }).getErrors('url').length).toBeGreaterThan(0);
  });
});

describe('isTopicLink', () => {
  it.each(['https://example.ch', 'http://example.ch/a?b=c', 'www.example.ch', 'example.ch/seite', 'http://localhost:4200'])('accepts %s', (url) => {
    expect(isTopicLink(url)).toBe(true);
  });

  it.each(['', '/calevent/x', '//example.ch', 'assets/bild.png', 'irgendwas', 'hans@example.ch', 'mailto:hans@example.ch', 'javascript:alert(1)'])('refuses «%s»', (url) => {
    expect(isTopicLink(url)).toBe(false);
  });
});

describe('colours', () => {
  it('chooses the readable text colour', () => {
    expect(textColorOn('#000080')).toBe('#ffffff');
    expect(textColorOn('#ffff00')).toBe('#000000');
    expect(textColorOn('')).toBe('#000000');
  });

  it('repeats the branch colours and stays grey for the centre', () => {
    expect(branchColor(8)).toBe(branchColor(0));
    expect(branchColor(-1)).toBe('#808080');
  });
});
