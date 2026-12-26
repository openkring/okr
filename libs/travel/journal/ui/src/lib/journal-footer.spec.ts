import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { JournalFooter } from './journal-footer';

const HTML = '<table style="color: red"><tbody><tr><td>MS <b>Fram</b> <a href="https://www.example.org">Web</a> <a href="mailto:a@example.org">Mail</a></td></tr></tbody></table>';

function setup(html: string) {
  const fixture = TestBed.createComponent(JournalFooter);
  // Vitest runs without the Angular compiler transform, so signal inputs cannot be bound through the fixture
  const input = signal(html);
  Object.assign(fixture.componentInstance, { html: input });
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  return { fixture, input, host, root: host.shadowRoot as ShadowRoot };
}

describe('JournalFooter', () => {
  let pageStyle: HTMLStyleElement;

  beforeEach(() => {
    TestBed.resetTestingModule();
    pageStyle = document.createElement('style');
    pageStyle.textContent = 'table { display: none }';
    document.head.appendChild(pageStyle);
  });
  afterEach(() => pageStyle.remove());

  it('draws the html with its styles in a shadow root, alone in its own div', () => {
    const { host, root } = setup(HTML);
    expect(host.querySelector('table')).toBeNull();
    const table = root.querySelector('table') as HTMLElement;
    expect(table.style.color).toBe('red');
    expect(table.parentElement?.tagName).toBe('DIV');
    expect(table.parentElement?.children).toHaveLength(1);
    expect(table.textContent).toContain('MS Fram');
  });

  it('is out of reach of the page styles', () => {
    const { host, root } = setup(HTML);
    const outside = document.body.appendChild(document.createElement('table'));
    expect(getComputedStyle(outside).display).toBe('none');
    // no selector of the page finds the table, and the shadow root holds only the component's own styles
    expect([...document.querySelectorAll('table')]).toEqual([outside]);
    expect(host.shadowRoot).not.toBeNull();
    const styles = [...root.querySelectorAll('style')].map((s) => s.textContent).join('');
    expect(styles).toContain('all: initial');
    expect(styles).toContain('contain: paint');
    // `all: initial` would bring back the phone's own text enlargement in landscape
    expect(styles).toContain('-webkit-text-size-adjust: 100%');
    expect(styles.indexOf('text-size-adjust')).toBeGreaterThan(styles.indexOf('all: initial'));
    expect(styles).not.toContain('display: none');
    outside.remove();
  });

  it('opens links in a new tab', () => {
    const { root } = setup(HTML);
    const [web, mail] = [...root.querySelectorAll('a')];
    expect(web.target).toBe('_blank');
    expect(web.rel).toBe('noopener noreferrer');
    expect(mail.getAttribute('href')).toBe('mailto:a@example.org');
    expect(mail.target).toBe('');
  });

  it('keeps only the text of a link that is no web, mail or phone address', () => {
    const { root } = setup('<a href="javascript:alert(1)">x</a><a href="/private/abc">y</a>');
    expect([...root.querySelectorAll('a')].map((a) => a.hasAttribute('href'))).toEqual([false, false]);
    expect(root.textContent).toContain('xy');
  });

  it('loads images without telling their server the address of the page', () => {
    const images: (string | null)[] = [];
    // an image starts to load as soon as it is in the document: the attribute must be there by then
    const replaceChildren = HTMLElement.prototype.replaceChildren;
    HTMLElement.prototype.replaceChildren = function (this: HTMLElement, ...nodes: (Node | string)[]) {
      for (const node of nodes) if (node instanceof DocumentFragment) images.push(...[...node.querySelectorAll('img')].map((i) => i.getAttribute('referrerpolicy')));
      replaceChildren.apply(this, nodes);
    };
    try {
      const { root } = setup('<p><img src="https://img.example.org/a.png"></p><img src="https://img.example.org/b.png" referrerpolicy="unsafe-url">');
      expect([...root.querySelectorAll('img')].map((i) => i.getAttribute('referrerpolicy'))).toEqual(['no-referrer', 'no-referrer']);
      expect(images).toEqual(['no-referrer', 'no-referrer']);
    } finally {
      HTMLElement.prototype.replaceChildren = replaceChildren;
    }
  });

  it('follows a new html', () => {
    const { fixture, input, root } = setup(HTML);
    input.set('<p>neu</p>');
    fixture.detectChanges();
    expect(root.querySelector('table')).toBeNull();
    expect(root.querySelector('p')?.textContent).toBe('neu');
  });
});
