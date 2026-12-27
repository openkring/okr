import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { NumberInput } from './number-input';

/** A NumberInput in a form that binds `stored ?? 30`, as most forms do. */
function setup(initial: number | null, integer = false) {
  const instance = TestBed.runInInjectionContext(() => new NumberInput());
  const cmp = instance as unknown as { shownValue(): number | null; onValueChange(v: number | null): void; onBlur(): void };
  const stored = signal<number | null>(initial);
  // Vitest runs without the Angular compiler transform, so signal inputs are replaced instead of bound
  const value = Object.assign(computed(() => stored() ?? 30), { set: (v: number | null) => stored.set(v) });
  Object.assign(cmp, { value, integer: signal(integer) });
  return { cmp, stored };
}

describe('NumberInput', () => {
  it('stays empty when cleared, although the form falls back to its default', () => {
    const { cmp, stored } = setup(24);
    expect(cmp.shownValue()).toBe(24);
    cmp.onValueChange(null);
    expect(stored()).toBeNull();
    expect(cmp.shownValue()).toBeNull();
  });

  it('takes the number typed after clearing', () => {
    const { cmp, stored } = setup(24);
    cmp.onValueChange(null);
    cmp.onValueChange(5);
    expect(cmp.shownValue()).toBe(5);
    expect(stored()).toBe(5);
  });

  it('shows the value of the form again when an empty field is left', () => {
    const { cmp } = setup(24);
    cmp.onValueChange(null);
    cmp.onBlur();
    expect(cmp.shownValue()).toBe(30);
  });

  it('keeps a typed 0 and truncates in an integer field', () => {
    const { cmp } = setup(24, true);
    cmp.onValueChange(0);
    expect(cmp.shownValue()).toBe(0);
    cmp.onValueChange(3.7);
    expect(cmp.shownValue()).toBe(3);
  });
});
