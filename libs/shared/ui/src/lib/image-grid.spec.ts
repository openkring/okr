import { beforeEach, describe, expect, it } from 'vitest';
import { NgStyle } from '@angular/common';
import { CUSTOM_ELEMENTS_SCHEMA, Input, Pipe, PipeTransform, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { I18nService } from '@okr/shared-i18n';
import { ImageConfig, ImageStyle, ImageType } from '@okr/shared-models';

import { ImageGrid } from './image-grid';
import { TileControl } from './tile-control.directive';

// Vitest compiles without the CLI's transform that declares signal inputs to the compiler: declare them here,
// or the bindings of the grid's template never reach the directive.
for (const [alias, required] of [['okrTileControl', true], ['tileEnabled', false]] as const) {
  (Input as unknown as (opts: object) => PropertyDecorator)({ isSignal: true, alias, required, transform: undefined })(TileControl.prototype, alias);
}

@Pipe({ name: 'svgIcon' }) class SvgIconStub implements PipeTransform { public transform(v: string): string { return v; } }
@Pipe({ name: 'jpgUrl' }) class JpgUrlStub implements PipeTransform { public transform(v: string): string { return v; } }
@Pipe({ name: 'pdfUrl' }) class PdfUrlStub implements PipeTransform { public transform(v: string): string { return v; } }
@Pipe({ name: 'thumbnailUrl' }) class ThumbnailUrlStub implements PipeTransform { public transform(v: string): string { return v; } }

const i18nStub = {
  translateAll: () => ({ image: signal('Bild {n} von {total}'), video: signal('Video {n} von {total}'), file: signal('Datei {n} von {total}') }),
};

const image = (label: string): ImageConfig => ({
  label, url: `tenant/t/${label}.jpg`, altText: `alt ${label}`, type: ImageType.Image,
}) as ImageConfig;

function setup(images: ImageConfig[], thumbUrls?: Record<string, string>, more: Record<string, unknown> = {}) {
  // the default style only: Ionic elements stay unknown elements, their content is rendered as is
  TestBed.overrideComponent(ImageGrid, {
    set: { imports: [NgStyle, TileControl, SvgIconStub, JpgUrlStub, PdfUrlStub, ThumbnailUrlStub], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
  });
  TestBed.configureTestingModule({ providers: [{ provide: I18nService, useValue: i18nStub }] });
  const fixture = TestBed.createComponent(ImageGrid);
  // Vitest runs without the Angular compiler transform, so signal inputs cannot be bound through the
  // fixture: replace them before the first change detection.
  Object.assign(fixture.componentInstance, {
    images: signal(images),
    imageStyle: signal({ width: '400', height: '300' } as unknown as ImageStyle),
    imgixBaseUrl: signal('https://imgix.test'),
    ...(thumbUrls ? { thumbUrls: signal(thumbUrls) } : {}),
    ...Object.fromEntries(Object.entries(more).map(([name, value]) => [name, signal(value)])),
  });
  fixture.detectChanges();
  return { component: fixture.componentInstance, host: fixture.nativeElement as HTMLElement };
}

const tiles = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('div.image-container')];

describe('ImageGrid, default style', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('without thumbUrls a tile is a background and holds no img', () => {
    const { host } = setup([image('a')]);
    expect(tiles(host)[0].style.backgroundImage).toContain('https://imgix.test/tenant/t/a.jpg');
    expect(host.querySelector('img')).toBeNull();
  });

  it('with a small address the tile is a lazy img with the alt text', () => {
    const { host } = setup([image('a')], { a: 'https://small.test/a.jpg' });
    const img = host.querySelector('img');
    expect(img?.getAttribute('loading')).toBe('lazy');
    expect(img?.getAttribute('src')).toBe('https://small.test/a.jpg');
    expect(img?.getAttribute('alt')).toBe('alt a');
    expect(tiles(host)[0].style.backgroundImage).toBe('');
  });

  it('an image without an entry keeps the background', () => {
    const { host } = setup([image('a'), image('constructor')], { a: 'https://small.test/a.jpg' });
    expect(host.querySelectorAll('img')).toHaveLength(1);
    expect(tiles(host)[1].style.backgroundImage).toContain('https://imgix.test/tenant/t/constructor.jpg');
    expect(tiles(host)[1].querySelector('img')).toBeNull();
  });

  it('a click on a small image emits the image with its large url', () => {
    const { host, component } = setup([image('a')], { a: 'https://small.test/a.jpg' });
    const clicked: ImageConfig[] = [];
    // OutputEmitterRef works without the compiler transform
    component.imageClicked.subscribe((i) => clicked.push(i));
    host.querySelector('img')?.click();
    expect(clicked).toHaveLength(1);
    expect(clicked[0].url).toBe('tenant/t/a.jpg');
  });
});

describe('ImageGrid, tiles as controls', () => {
  beforeEach(() => TestBed.resetTestingModule());

  const controls = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[role=button]')];
  const press = (el: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(event);
    return event;
  };

  for (const albumStyle of ['grid', 'pinterest', 'collage']) {
    it(`${albumStyle}: every image is focusable, named and opened by Enter and Space`, () => {
      const { host, component } = setup([image('a'), image('b')], undefined, { albumStyle });
      const clicked: string[] = [];
      component.imageClicked.subscribe((i) => clicked.push(i.label));
      expect(controls(host).map((c) => c.getAttribute('aria-label'))).toEqual(['Bild 1 von 2, alt a', 'Bild 2 von 2, alt b']);
      expect(controls(host).every((c) => c.tabIndex === 0)).toBe(true);
      press(controls(host)[0], 'Enter');
      expect(press(controls(host)[1], ' ').defaultPrevented).toBe(true);   // or the page scrolls
      expect(clicked).toEqual(['a', 'b']);
    });

    it(`${albumStyle}: no controls when a tap opens nothing`, () => {
      const { host, component } = setup([image('a')], undefined, { albumStyle, interactive: false });
      const clicked: string[] = [];
      component.imageClicked.subscribe((i) => clicked.push(i.label));
      expect(host.querySelector('[role], [tabindex], [aria-label]')).toBeNull();
      const tile = host.querySelector<HTMLElement>('.image-container, img');
      expect(tile).not.toBeNull();
      if (tile) { press(tile, 'Enter'); tile.click(); }
      expect(clicked).toEqual([]);
    });
  }

  it('other keys, held keys and shortcuts open nothing', () => {
    const { host, component } = setup([image('a')]);
    const clicked: string[] = [];
    component.imageClicked.subscribe((i) => clicked.push(i.label));
    const [tile] = controls(host);
    press(tile, 'a');
    press(tile, 'Enter', { repeat: true });
    press(tile, 'Enter', { metaKey: true });
    expect(clicked).toEqual([]);
  });

  it('a video that is still being prepared is no control, a ready one is', () => {
    const video = (label: string, more: Partial<ImageConfig>) => ({ ...image(label), type: ImageType.Video, ...more }) as ImageConfig;
    const { host } = setup([
      video('pending', { pending: true }), video('gone', { url: '' }), video('ready', {}), video('private', { url: 'https://signed.test/p.jpg' }),
    ]);
    expect(controls(host).map((c) => c.getAttribute('aria-label'))).toEqual(['Video 3 von 4, alt ready', 'Video 4 von 4, alt private']);
  });

  it('the name holds the badge, but never the label', () => {
    const { host } = setup([{ ...image('key-1'), altText: '' }, image('b')], undefined, { imageBadges: { b: '❤ 2' } });
    expect(controls(host).map((c) => c.getAttribute('aria-label'))).toEqual(['Bild 1 von 2', 'Bild 2 von 2, alt b, ❤ 2']);
  });
});
