import { NgStyle } from '@angular/common';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Browser } from '@capacitor/browser';
import { ModalController, ToastController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ENV } from '@okr/shared-config';
import { ImageActionType, ImageConfig, ImageStyle, ImageType } from '@okr/shared-models';

import { IMAGE_LINK_HANDLER, ImageLinkHandler } from './image-link';
import { Img } from './img';

vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn(async () => undefined) } }));

const open = vi.mocked(Browser.open);

/** Clicks an image with this link; `handler` as a host provides it. */
async function click(actionUrl: string, options: { handler?: ImageLinkHandler } = {}): Promise<void> {
  TestBed.configureTestingModule({
    providers: [
      { provide: ENV, useValue: { services: { imgixBaseUrl: 'https://imgix.test' } } },
      { provide: ModalController, useValue: {} }, { provide: ToastController, useValue: {} },
      ...(options.handler ? [{ provide: IMAGE_LINK_HANDLER, useValue: options.handler }] : []),
    ],
  });
  TestBed.overrideComponent(Img, { set: { imports: [NgStyle], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
  const fixture = TestBed.createComponent(Img);
  // Vitest runs without the Angular compiler transform, so signal inputs cannot be bound through the fixture
  Object.assign(fixture.componentInstance, {
    image: signal({ label: 'a', url: 'https://img.test/a.jpg', altText: 'a', type: ImageType.Image, actionUrl } as ImageConfig),
    imageStyle: signal({ action: ImageActionType.FollowLink } as unknown as ImageStyle),
  });
  fixture.detectChanges();
  (fixture.nativeElement as HTMLElement).querySelector('img')?.click();
  await Promise.resolve();
}

describe('Img, an image with a link', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    open.mockClear();
  });

  it.each(['', '  '])('does nothing without a target (%j)', async (url) => {
    await click(url);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['https://www.example.org', '/private/abc', 'mailto:a@example.org'])('opens %j as before', async (url) => {
    await click(url);
    expect(open).toHaveBeenCalledExactlyOnceWith({ url });
  });

  it('never opens a script', async () => {
    const handler = vi.fn(() => true);
    await click('javascript:alert(1)', { handler });
    expect(open).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('leaves a target to the host that follows it itself', async () => {
    const handler = vi.fn(() => true);
    await click('/g/j1/CODE?page=abc', { handler });
    expect(handler).toHaveBeenCalledExactlyOnceWith('/g/j1/CODE?page=abc');
    expect(open).not.toHaveBeenCalled();
  });

  it('opens a target that the host does not take', async () => {
    await click('https://www.example.org', { handler: () => false });
    expect(open).toHaveBeenCalledExactlyOnceWith({ url: 'https://www.example.org' });
  });

  it('does not ask the host about an empty target', async () => {
    const handler = vi.fn(() => true);
    await click('', { handler });
    expect(handler).not.toHaveBeenCalled();
  });
});
