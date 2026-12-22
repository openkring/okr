import { Component, ComponentRef, DestroyRef, ViewContainerRef, effect, inject, input, signal, untracked, viewChild } from '@angular/core';

import { SectionModel } from '@okr/shared-models';
import { DeferError, Spinner } from '@okr/shared-ui';
// type-only: a runtime import here would bind the drawing libs into the page's eager chunk
import type { VectorSectionComponent } from './vector-section';

/**
 * Renders a vector (drawing) section with its component — and through it the drawing libs — loaded on demand.
 *
 * `vector-section.ts` must not be imported statically from the section dispatcher: `@defer` alone keeps the static
 * import edge (lazy-loading skill, spec 1.239 §12). The component is created by hand after a dynamic `import()`.
 * Fabric never loads here at all: the section shows the stored SVG as an `<img>`; the editor is a separate page.
 */
@Component({
  selector: 'okr-vector-section-host',
  standalone: true,
  imports: [Spinner, DeferError],
  template: `
    <ng-container #host />
    @if (failed()) {
      <okr-defer-error />
    } @else if (!ref()) {
      <okr-spinner />
    }
  `,
})
export class VectorSectionHost {
  public readonly section = input.required<SectionModel>();

  private readonly host = viewChild('host', { read: ViewContainerRef });
  protected readonly ref = signal<ComponentRef<VectorSectionComponent> | undefined>(undefined);
  protected readonly failed = signal(false);
  private loading = false;

  constructor() {
    effect(() => {
      const host = this.host();
      if (!host || this.loading || untracked(() => this.ref())) return;
      this.loading = true;
      void (async () => {
        try {
          const { VectorSectionComponent } = await import('./vector-section');
          const ref = host.createComponent(VectorSectionComponent);
          ref.setInput('section', untracked(() => this.section()));
          ref.changeDetectorRef.detectChanges();
          this.ref.set(ref);
        } catch (error) {
          console.error('VectorSectionHost: loading the vector section failed', error);
          this.failed.set(true);
        }
      })();
    });

    // keep the input reactive — read the signals before the early return so the effect keeps tracking them
    effect(() => {
      const section = this.section();
      const ref = this.ref();
      if (!ref) return;
      ref.setInput('section', section);
    });

    inject(DestroyRef).onDestroy(() => this.ref()?.destroy());
  }
}
