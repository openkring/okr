import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Directive, Input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

const holder = vi.hoisted(() => ({ native: false }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => holder.native, convertFileSrc: (uri: string) => `capacitor://localhost/_capacitor_file_${uri.slice(7)}` },
}));
vi.mock('@okr/content-document-data-access', () => ({ OfflineFolderService: class OfflineFolderService {} }));

import { OfflineFolderService } from '@okr/content-document-data-access';
import { ENV } from '@okr/shared-config';
import { ImgDirective } from '@okr/shared-ui';

import { DRAWING_UI_I18N_KEYS, DrawingUiI18n } from './drawing-ui-i18n';
import { DrawingViewer } from './drawing-viewer';

const i18n = Object.fromEntries(Object.keys(DRAWING_UI_I18N_KEYS).map((k) => [k, signal(k)])) as unknown as DrawingUiI18n;

const SVG_PATH = 'tenant/scs/document/dr1-2026-12-23T10-00-00-000Z.svg';

/** A pinned folder holds the version `v1` (spec 1.239 §12), downloaded from SVG_PATH; `x1` is another document's file. */
const offlineFolders = {
  enabled: signal(true),
  entry: (docKey: string) => ({
    v1: { storedAt: '2026-12-23', storedFormat: 'svg', path: SVG_PATH, model: { type: 'drawing' } },
    x1: { storedAt: '2026-12-23', storedFormat: 'svg', path: 'tenant/scs/document/other.svg', model: { type: 'drawing' } },
  } as Record<string, unknown>)[docKey],
  localUri: async (docKey: string, format?: string) => (format === 'svg' ? `file:///lib/offline/files/${docKey}.svg` : undefined),
};

/**
 * Stands in for ImgDirective: Vitest runs without the Angular compiler transform, so the directive's signal inputs are
 * not registered and `[fallback]` would be an unknown property (NG0303). Records the bound fallback for assertions.
 */
@Directive({ selector: 'img[okrImg]' })
class ImgStub {
  @Input() public fallback: string | undefined;
}

function setup(canEdit: boolean, documentKey?: string, svgPath = SVG_PATH) {
  TestBed.overrideComponent(DrawingViewer, { remove: { imports: [ImgDirective] }, add: { imports: [ImgStub] } });
  TestBed.configureTestingModule({
    imports: [DrawingViewer],
    providers: [
      { provide: ENV, useValue: { services: { imgixBaseUrl: 'https://img.example.com' } } },
      { provide: OfflineFolderService, useValue: offlineFolders },
    ],
  });
  const fixture = TestBed.createComponent(DrawingViewer);
  // Vitest runs without the Angular compiler transform, so signal inputs are not registered: replace them before the first render
  Object.assign(fixture.componentInstance, {
    svgUrl: signal('https://img.example.com/tenant/scs/document/a.svg'),
    documentKey: signal(documentKey),
    svgPath: signal(svgPath),
    canEdit: signal(canEdit),
    i18n: signal(i18n),
  });
  fixture.detectChanges();
  let edits = 0;
  fixture.componentInstance.edit.subscribe(() => edits++);
  return { fixture, el: fixture.nativeElement as HTMLElement, edits: () => edits };
}

async function settle(fixture: { detectChanges(): void; whenStable(): Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise(r => setTimeout(r, 0));
    fixture.detectChanges();
    await fixture.whenStable();
  }
}

describe('DrawingViewer', () => {
  beforeEach(() => {
    holder.native = false;
    TestBed.resetTestingModule();
  });

  it('renders the SVG rendition as an image', () => {
    const { el } = setup(false);
    const img = el.querySelector('img');
    expect(img?.getAttribute('src')).toBe('https://img.example.com/tenant/scs/document/a.svg');
    expect(img?.getAttribute('alt')).toBe('viewer_alt');
  });

  it('shows no edit button without canEdit, and never emits edit', () => {
    const { el, fixture, edits } = setup(false);
    expect(el.querySelector('button')).toBeNull();
    (fixture.componentInstance as unknown as { onEdit(): void }).onEdit();
    expect(edits()).toBe(0);
  });

  it('emits edit when the edit button is tapped with canEdit', () => {
    const { el, edits } = setup(true);
    const button = el.querySelector('button');
    expect(button).not.toBeNull();
    button?.click();
    expect(edits()).toBe(1);
  });

  it('shows the offline copy of a pinned version in the native app, the online SVG as its fallback', async () => {
    holder.native = true;
    const { el, fixture } = setup(false, 'v1');
    await settle(fixture);
    const img = el.querySelector('img');
    expect(img?.getAttribute('src')).toBe('capacitor://localhost/_capacitor_file_/lib/offline/files/v1.svg');
    expect(fixture.debugElement.query((d) => d.name === 'img').injector.get(ImgStub).fallback).toBe('https://img.example.com/tenant/scs/document/a.svg');
  });

  it('shows the online SVG for a version without offline copy, and on the web', async () => {
    holder.native = true;
    const native = setup(false, 'v2');
    await settle(native.fixture);
    expect(native.el.querySelector('img')?.getAttribute('src')).toBe('https://img.example.com/tenant/scs/document/a.svg');

    TestBed.resetTestingModule();
    holder.native = false;
    const web = setup(false, 'v1');
    await settle(web.fixture);
    expect(web.el.querySelector('img')?.getAttribute('src')).toBe('https://img.example.com/tenant/scs/document/a.svg');
  });

  it('shows the online SVG when the stored copy was not downloaded from this drawing\'s SVG path (S22)', async () => {
    holder.native = true;
    const foreign = setup(false, 'x1');
    await settle(foreign.fixture);
    expect(foreign.el.querySelector('img')?.getAttribute('src')).toBe('https://img.example.com/tenant/scs/document/a.svg');

    TestBed.resetTestingModule();
    const otherPath = setup(false, 'v1', 'tenant/scs/document/dr2-2026-12-23T10-00-00-000Z.svg');
    await settle(otherPath.fixture);
    expect(otherPath.el.querySelector('img')?.getAttribute('src')).toBe('https://img.example.com/tenant/scs/document/a.svg');

    TestBed.resetTestingModule();
    const noPath = setup(false, 'v1', '');
    await settle(noPath.fixture);
    expect(noPath.el.querySelector('img')?.getAttribute('src')).toBe('https://img.example.com/tenant/scs/document/a.svg');
  });
});
