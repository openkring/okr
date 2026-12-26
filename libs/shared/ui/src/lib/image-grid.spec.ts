import { beforeEach, describe, expect, it } from 'vitest';
import { NgStyle } from '@angular/common';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ImageConfig, ImageStyle, ImageType } from '@okr/shared-models';

import { ImageGrid } from './image-grid';

const image = (label: string): ImageConfig => ({
  label, url: `tenant/t/${label}.jpg`, altText: `alt ${label}`, type: ImageType.Image,
}) as ImageConfig;

function setup(images: ImageConfig[], thumbUrls?: Record<string, string>) {
  // the default style only: Ionic elements stay unknown elements, their content is rendered as is
  TestBed.overrideComponent(ImageGrid, { set: { imports: [NgStyle], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
  const fixture = TestBed.createComponent(ImageGrid);
  // Vitest runs without the Angular compiler transform, so signal inputs cannot be bound through the
  // fixture: replace them before the first change detection.
  Object.assign(fixture.componentInstance, {
    images: signal(images),
    imageStyle: signal({ width: '400', height: '300' } as unknown as ImageStyle),
    imgixBaseUrl: signal('https://imgix.test'),
    ...(thumbUrls ? { thumbUrls: signal(thumbUrls) } : {}),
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
