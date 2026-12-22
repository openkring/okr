import { describe, expect, it } from 'vitest';

import { DRAWING_HISTORY_CAP, DrawingHistory } from './drawing-history';

describe('DrawingHistory', () => {
  it('undo on an empty history returns undefined', () => {
    const h = new DrawingHistory<string>();
    expect(h.undo()).toBeUndefined();
    expect(h.redo()).toBeUndefined();
    expect(h.canUndo()).toBe(false);
    expect(h.canRedo()).toBe(false);
  });

  it('undo returns the previous snapshot, redo the next one', () => {
    const h = new DrawingHistory<string>();
    h.push('a');
    h.push('b');
    h.push('c');
    expect(h.undo()).toBe('b');
    expect(h.undo()).toBe('a');
    expect(h.undo()).toBeUndefined();   // 'a' is the initial state: nothing older to go back to
    expect(h.redo()).toBe('b');
    expect(h.redo()).toBe('c');
    expect(h.redo()).toBeUndefined();
  });

  it('a push after undo clears the redo branch', () => {
    const h = new DrawingHistory<string>();
    h.push('a');
    h.push('b');
    expect(h.undo()).toBe('a');
    expect(h.canRedo()).toBe(true);
    h.push('x');
    expect(h.canRedo()).toBe(false);
    expect(h.redo()).toBeUndefined();
    expect(h.undo()).toBe('a');
  });

  it(`51 pushes keep the newest ${DRAWING_HISTORY_CAP}`, () => {
    const h = new DrawingHistory<number>();
    for (let i = 0; i < 51; i++) h.push(i);
    expect(h.size()).toBe(50);
    let last: number | undefined;
    let steps = 0;
    for (let s = h.undo(); s !== undefined; s = h.undo()) {
      last = s;
      steps++;
    }
    expect(steps).toBe(49);
    expect(last).toBe(1);   // snapshot 0 was dropped
  });

  it('ignores a push equal to the current snapshot', () => {
    const h = new DrawingHistory<string>();
    h.push('a');
    h.push('a');
    expect(h.size()).toBe(1);
  });

  it('reset starts a fresh history with one snapshot', () => {
    const h = new DrawingHistory<string>();
    h.push('a');
    h.push('b');
    h.reset('z');
    expect(h.size()).toBe(1);
    expect(h.current()).toBe('z');
    expect(h.undo()).toBeUndefined();
    h.reset();
    expect(h.size()).toBe(0);
    expect(h.current()).toBeUndefined();
  });

  it('honours a custom cap', () => {
    const h = new DrawingHistory<number>(3);
    for (let i = 0; i < 10; i++) h.push(i);
    expect(h.size()).toBe(3);
  });
});
