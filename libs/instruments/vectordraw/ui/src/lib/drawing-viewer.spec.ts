import { beforeEach, describe, expect, it } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ENV } from '@okr/shared-config';

import { DRAWING_UI_I18N_KEYS, DrawingUiI18n } from './drawing-ui-i18n';
import { DrawingViewer } from './drawing-viewer';

const i18n = Object.fromEntries(Object.keys(DRAWING_UI_I18N_KEYS).map((k) => [k, signal(k)])) as unknown as DrawingUiI18n;

function setup(canEdit: boolean) {
  TestBed.configureTestingModule({
    imports: [DrawingViewer],
    providers: [{ provide: ENV, useValue: { services: { imgixBaseUrl: 'https://img.example.com' } } }],
  });
  const fixture = TestBed.createComponent(DrawingViewer);
  // Vitest runs without the Angular compiler transform, so signal inputs are not registered: replace them before the first render
  Object.assign(fixture.componentInstance, {
    svgUrl: signal('https://img.example.com/tenant/scs/document/a.svg'),
    canEdit: signal(canEdit),
    i18n: signal(i18n),
  });
  fixture.detectChanges();
  let edits = 0;
  fixture.componentInstance.edit.subscribe(() => edits++);
  return { fixture, el: fixture.nativeElement as HTMLElement, edits: () => edits };
}

describe('DrawingViewer', () => {
  beforeEach(() => TestBed.resetTestingModule());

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
});
