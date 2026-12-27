import '@angular/compiler';
import { Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppNavigationService } from '@okr/shared-util-angular';

import { followTextLink } from './text-link';

describe('followTextLink', () => {
  const navigateByUrl = vi.fn().mockResolvedValue(true);
  const router = { url: '/private/start', navigateByUrl } as unknown as Router;
  const nav = { resetLinkHistory: vi.fn(), pushLink: vi.fn() };
  let prevented: boolean;
  const listener = (event: MouseEvent) => {
    followTextLink(router, nav as unknown as AppNavigationService, event);
    prevented = event.defaultPrevented;
    event.preventDefault(); // jsdom cannot navigate
  };

  beforeEach(() => { navigateByUrl.mockClear(); document.body.addEventListener('click', listener); });
  afterEach(() => { document.body.removeEventListener('click', listener); document.body.innerHTML = ''; });

  const click = (html: string, init: MouseEventInit = {}, selector = 'a') => {
    document.body.innerHTML = html;
    document.querySelector(selector)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  };

  it('opens an app page through the router, also from an element inside the link', () => {
    click('<a href="/private/x/c-contentpage"><b>X</b></a>', {}, 'b');
    expect(navigateByUrl).toHaveBeenCalledWith('/private/x/c-contentpage');
    expect(prevented).toBe(true);
    expect(nav.resetLinkHistory).toHaveBeenCalledWith('/private/start');
    expect(nav.pushLink).toHaveBeenCalledWith('/private/x/c-contentpage');
  });

  it.each([
    ['a website path', '<a href="/impressum">X</a>', {}],
    ['a web link', '<a href="https://seeclub.org">X</a>', {}],
    ['a link into a new tab', '<a href="/private/x" target="_blank">X</a>', {}],
    ['a download', '<a href="/private/x" download>X</a>', {}],
    ['a click with cmd', '<a href="/private/x">X</a>', { metaKey: true }],
    ['a click with ctrl', '<a href="/private/x">X</a>', { ctrlKey: true }],
  ])('leaves %s to the browser', (_name, html, init) => {
    click(html, init);
    expect(navigateByUrl).not.toHaveBeenCalled();
    expect(prevented).toBe(false);
  });

  it('does not reload the page that is already open', () => {
    click('<a href="/private/start">X</a>');
    expect(navigateByUrl).not.toHaveBeenCalled();
    expect(prevented).toBe(true);
  });

  it('ignores a click that is already handled', () => {
    document.body.innerHTML = '<a href="/private/x">X</a>';
    const link = document.querySelector('a') as HTMLAnchorElement;
    link.addEventListener('click', (e) => e.preventDefault());
    link.click();
    expect(navigateByUrl).not.toHaveBeenCalled();
  });
});
