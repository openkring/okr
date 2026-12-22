import { Component, Input, signal, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

// the real dispatcher renders every section type; a stub keeps its import graph out of the test
vi.mock('@okr/cms-section-feature', async () => {
  const { Component: Cmp } = await import('@angular/core');
  @Cmp({
    selector: 'okr-section-dispatcher', standalone: true, inputs: ['section', 'currentUser', 'editMode'],
    template: '<div class="dispatcher">{{ section?.okey }}</div>',
  })
  class SectionDispatcher {
    public section: { okey: string } | undefined;
    public currentUser: unknown;
    public editMode = false;
  }
  return { SectionDispatcher };
});

import { SectionService } from '@okr/cms-section-data-access';
import { SectionModel } from '@okr/shared-models';
import { PresentationI18n } from '@okr/instruments-presentation-util';

import { PresentationSectionItem } from './presentation-section-item';

/**
 * Vitest compiles components in JIT, without the Angular CLI's JIT transform that declares signal inputs
 * (`input()`) to the compiler. Declare them here the way that transform does, or no binding reaches them.
 */
function declareSignalInputs(type: Type<unknown>, inputs: Record<string, boolean>): void {
  for (const [name, required] of Object.entries(inputs)) {
    (Input as unknown as (opts: object) => PropertyDecorator)({ isSignal: true, alias: name, required, transform: undefined })(type.prototype as object, name);
  }
}
declareSignalInputs(PresentationSectionItem, { sectionKey: true, i18n: true, currentUser: false });

const i18n = new Proxy({}, { get: (_t, key) => () => String(key) }) as unknown as PresentationI18n;

@Component({
  standalone: true,
  imports: [PresentationSectionItem],
  template: `<okr-presentation-section-item [sectionKey]="key()" [i18n]="i18n" />`,
})
class Host {
  protected readonly i18n = i18n;
  public readonly key = signal('s1');
}

async function render(read: () => unknown): Promise<HTMLElement> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [Host],
    providers: [{ provide: SectionService, useValue: { read: vi.fn(read) } }],
  });
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('PresentationSectionItem', () => {
  it('shows the placeholder when reading the section fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const el = await render(() => throwError(() => new Error('permission-denied')));
    expect(el.textContent).toContain('contentUnavailable');
    expect(el.querySelector('.dispatcher')).toBeNull();
    warn.mockRestore();
  });

  it('shows the placeholder when the section does not exist', async () => {
    const el = await render(() => of(undefined));
    expect(el.textContent).toContain('contentUnavailable');
  });

  it('renders the section through the dispatcher', async () => {
    const section = { okey: 's1', type: 'article', tenants: ['scs'] } as unknown as SectionModel;
    const el = await render(() => of(section));
    expect(el.querySelector('.dispatcher')?.textContent).toBe('s1');
    expect(el.textContent).not.toContain('contentUnavailable');
  });
});

