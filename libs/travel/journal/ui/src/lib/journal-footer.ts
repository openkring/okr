import { Component, effect, ElementRef, inject, input } from '@angular/core';

/** Nothing of the page reaches in, and nothing of the footer reaches out: its own inline styles may try to. */
const STYLES = `
  :host { all: initial; display: block; max-width: 100%; margin: 24px 0; overflow: hidden; contain: paint;
    color: var(--site-ink, #000); font-family: var(--site-font, sans-serif);
    -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
  div { max-width: 100%; overflow-wrap: anywhere; }
  img, table { max-width: 100% !important; }
  img { height: auto; }
`;

/**
 * The author's footer under a footprint (spec 1.243), drawn as in a mail: with its inline styles, in a shadow root of its
 * own. Not `ViewEncapsulation.ShadowDom`: Angular copies the styles of the other components into such a root.
 */
@Component({
  selector: 'okr-journal-footer',
  template: '',
})
export class JournalFooter {
  /** the cleaned html of the server (`GuestJournalView.footer`) */
  public readonly html = input.required<string>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private content?: HTMLElement;

  public constructor() {
    effect(() => this.draw(this.html()));
  }

  private draw(html: string): void {
    this.content ??= this.createContent();
    // Past Angular's sanitiser on purpose: it drops inline styles, and the server has cleaned the html (render-footer.ts).
    // On its own in the div, never joined with other html, so that it cannot close a tag of ours.
    // Parsed in a template first: an image loads as soon as it is in the page, and must not send the page's address then.
    const template = document.createElement('template');
    template.innerHTML = html;
    for (const image of template.content.querySelectorAll('img')) image.setAttribute('referrerpolicy', 'no-referrer');
    for (const link of template.content.querySelectorAll<HTMLAnchorElement>('a[href], area[href]')) this.secure(link);
    this.content.replaceChildren(template.content);
  }

  private createContent(): HTMLElement {
    const root = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    const content = document.createElement('div');
    root.append(style, content);
    return content;
  }

  /** Web links open a new tab without access to this page; anything but web, mail and phone keeps only its text. */
  private secure(link: HTMLAnchorElement): void {
    const href = (link.getAttribute('href') ?? '').trim();
    if (/^https?:\/\//i.test(href)) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    } else {
      link.removeAttribute('target');
      if (!/^(mailto|tel):/i.test(href)) link.removeAttribute('href');
    }
  }
}
