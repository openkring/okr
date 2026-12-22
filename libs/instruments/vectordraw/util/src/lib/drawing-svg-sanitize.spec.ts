import { describe, expect, it } from 'vitest';

import { sanitizeSvgForImport } from './drawing-svg-sanitize';

const wrap = (body: string, attrs = ''): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${body}</svg>`;

describe('sanitizeSvgForImport', () => {
  it('keeps a harmless drawing unchanged in substance', () => {
    const { svg, dropped } = sanitizeSvgForImport(wrap('<g><rect x="1" y="2" width="3" height="4" fill="#f00"/><path d="M0 0L1 1"/></g>'));
    expect(dropped).toEqual([]);
    expect(svg).toContain('<rect');
    expect(svg).toContain('<path');
  });

  it('removes <script> elements', () => {
    const { svg, dropped } = sanitizeSvgForImport(wrap('<script>alert(1)</script><rect width="1" height="1"/>'));
    expect(svg).not.toContain('script');
    expect(svg).not.toContain('alert');
    expect(svg).toContain('<rect');
    expect(dropped).toContain('script');
  });

  it('removes on* event handler attributes, also on the root', () => {
    const { svg, dropped } = sanitizeSvgForImport(wrap('<rect onclick="evil()" width="1" height="1"/>', 'onload="evil()"'));
    expect(svg).not.toMatch(/onload|onclick|evil/);
    expect(dropped).toContain('eventHandlers');
  });

  it('removes <foreignObject> with everything inside', () => {
    const { svg, dropped } = sanitizeSvgForImport(
      wrap('<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><iframe src="https://evil.example"></iframe></div></foreignObject>'),
    );
    expect(svg).not.toMatch(/foreignObject|iframe|evil/);
    expect(dropped).toContain('foreignObject');
  });

  it('removes external href and xlink:href references', () => {
    const { svg, dropped } = sanitizeSvgForImport(
      wrap('<image href="https://evil.example/a.png" width="1" height="1"/><use xlink:href="https://evil.example/s.svg#x"/>'),
    );
    expect(svg).not.toContain('evil.example');
    expect(dropped).toContain('externalLinks');
  });

  it('removes javascript: hrefs', () => {
    const { svg, dropped } = sanitizeSvgForImport(wrap('<a href="javascript:alert(1)"><rect width="1" height="1"/></a>'));
    expect(svg).not.toMatch(/javascript|alert/i);
    expect(svg).toContain('<rect');   // the link is unwrapped, its shape stays
    expect(dropped).toContain('externalLinks');
  });

  it('keeps same-document, data:image and allowed-origin references', () => {
    const { svg, dropped } = sanitizeSvgForImport(
      wrap(
        '<defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs>' +
          '<rect fill="url(#g)" width="1" height="1"/>' +
          '<image href="data:image/png;base64,AAAA" width="1" height="1"/>' +
          '<image href="https://img.example.com/a.png" width="1" height="1"/>',
      ),
      ['https://img.example.com'],
    );
    expect(dropped).toEqual([]);
    expect(svg).toContain('url(#g)');
    expect(svg).toContain('data:image/png;base64,AAAA');
    expect(svg).toContain('https://img.example.com/a.png');
  });

  it('drops data: references that are not images', () => {
    const { svg, dropped } = sanitizeSvgForImport(wrap('<image href="data:text/html,&lt;script&gt;x&lt;/script&gt;" width="1" height="1"/>'));
    expect(svg).not.toContain('data:text');
    expect(dropped).toContain('externalLinks');
  });

  it('removes external url() in attributes and @import in <style>', () => {
    const { svg, dropped } = sanitizeSvgForImport(
      wrap('<style>@import url(https://evil.example/x.css); rect { fill: red; }</style><rect fill="url(https://evil.example/#p)" width="1" height="1"/>'),
    );
    expect(svg).not.toContain('evil.example');
    expect(svg).toContain('fill: red');
    expect(dropped).toContain('externalLinks');
  });

  it('drops unsupported features and names them once', () => {
    const { svg, dropped } = sanitizeSvgForImport(
      wrap('<filter id="f"><feGaussianBlur stdDeviation="2"/></filter><mask id="m"/><mask id="n"/><rect filter="url(#f)" width="1" height="1"/><animate attributeName="x"/>'),
    );
    expect(svg).not.toMatch(/<filter|<mask|<animate|feGaussianBlur/);
    expect(dropped).toEqual(expect.arrayContaining(['filter', 'mask', 'animate']));
    expect(dropped.filter((d) => d === 'mask')).toHaveLength(1);
  });

  it('rejects anything that is not an SVG document', () => {
    expect(sanitizeSvgForImport('<html><body/></html>')).toEqual({ svg: '', dropped: ['invalid'] });
    expect(sanitizeSvgForImport('not xml <<<')).toEqual({ svg: '', dropped: ['invalid'] });
  });

  it('removes upper-case <SCRIPT> and mixed-case OnLoad', () => {
    const { svg, dropped } = sanitizeSvgForImport(wrap('<SCRIPT>alert(1)</SCRIPT><rect OnLoad="evil()" width="1" height="1"/>'));
    expect(svg).not.toMatch(/script|alert|onload|evil/i);
    expect(dropped).toEqual(expect.arrayContaining(['SCRIPT', 'eventHandlers']));
  });

  it('drops a hostile id and keeps a plain one', () => {
    const { svg, dropped } = sanitizeSvgForImport(wrap('<rect id="a&quot; onclick=&quot;x" width="1" height="1"/><rect id="ok_1.a-b" width="1" height="1"/>'));
    expect(svg).not.toContain('onclick');
    expect(svg).toContain('id="ok_1.a-b"');
    expect(dropped).toContain('ids');
  });

  it('neutralises markup injected through an unescaped font-family (Fabric export)', () => {
    const fabricLike = wrap('<text font-family="x"/><script>alert(1)</script><foo a="" font-size="12"><tspan>Hi</tspan></text>');
    const { svg } = sanitizeSvgForImport(fabricLike);
    expect(svg).not.toMatch(/script|alert|<foo/);
  });

  it('keeps only allow-listed properties in a style attribute', () => {
    const { svg, dropped } = sanitizeSvgForImport(
      wrap('<rect style="fill: red; /* c */ behavior: url(x.htc); stroke-width: 2; fill: url(https://evil.example/#p); -moz-binding: url(y)" width="1" height="1"/>'),
    );
    expect(svg).toContain('fill: red');
    expect(svg).toContain('stroke-width: 2');
    expect(svg).not.toMatch(/behavior|binding|evil|htc|\/\*/);
    expect(dropped).toContain('externalLinks');
  });

  it('removes style=url(http…) and a style with only unknown properties', () => {
    const { svg } = sanitizeSvgForImport(wrap('<rect style="background:url(http://evil.example/a.png)" width="1" height="1"/><rect style="fill:url(#g)" width="1" height="1"/>'));
    expect(svg).not.toContain('evil.example');
    expect(svg).not.toContain('background');
    expect(svg).toContain('fill: url(#g)');
  });

  it('keeps plain <style> rules and drops at-rules, comments, hostile selectors and url()', () => {
    const { svg, dropped } = sanitizeSvgForImport(
      wrap('<style><![CDATA[ /* x */ @font-face { font-family: f; src: url(https://evil.example/f.woff) } .a { fill: blue; cursor: url(https://evil.example/c.cur) } rect[x="1"] { fill: red } ]]></style><rect class="a" width="1" height="1"/>'),
    );
    expect(svg).toContain('.a { fill: blue }');
    expect(svg).not.toMatch(/evil|font-face|cursor|\[x=|\/\*/);
    expect(dropped).toEqual(expect.arrayContaining(['styles']));
  });

  it('rejects quotes inside url() and unknown CSS functions', () => {
    const { svg } = sanitizeSvgForImport(
      wrap("<rect style=\"fill: url('#g'); stroke: var(--x); stroke-width: calc(1px + 2px); opacity: attr(data-o); fill-opacity: 0.5\" width=\"1\" height=\"1\"/>"),
    );
    expect(svg).not.toMatch(/url|var\(|calc|attr\(/);
    expect(svg).toContain('fill-opacity: 0.5');
  });

  it('keeps colour functions, url(#id) and transforms on transform only', () => {
    const { svg } = sanitizeSvgForImport(
      wrap('<rect style="fill: rgba(1, 2, 3, 0.5); stroke: hsl(10, 50%, 50%); clip-path: url(#c); transform: translate(1px, 2px) rotate(3deg); opacity: rotate(1deg)" width="1" height="1"/>'),
    );
    expect(svg).toContain('fill: rgba(1, 2, 3, 0.5)');
    expect(svg).toContain('stroke: hsl(10, 50%, 50%)');
    expect(svg).toContain('clip-path: url(#c)');
    expect(svg).toContain('transform: translate(1px, 2px) rotate(3deg)');
    expect(svg).not.toContain('opacity');
  });
  it('drops <metadata> elements (the native document is re-embedded after sanitising)', () => {
    const { svg } = sanitizeSvgForImport(wrap('<metadata id="okr-drawing">{"x":1}</metadata><metadata><rdf/></metadata><rect width="1" height="1"/>'));
    expect(svg).not.toContain('metadata');
    expect(svg).toContain('<rect');
  });

  it('turns CDATA sections into escaped text (no CDATA survives sanitising)', () => {
    const { svg } = sanitizeSvgForImport(wrap('<title><![CDATA[<metadata id="okr-drawing"> & <b>]]></title><desc>a<![CDATA[<x>]]>b</desc>'));
    expect(svg).not.toContain('CDATA');
    expect(svg).toContain('<title>&lt;metadata id="okr-drawing"&gt; &amp; &lt;b&gt;</title>');
    expect(svg).toContain('<desc>a&lt;x&gt;b</desc>');
  });
});
