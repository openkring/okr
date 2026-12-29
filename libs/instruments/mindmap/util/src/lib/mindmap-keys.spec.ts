import { describe, expect, it } from 'vitest';

import { MindmapKey, mindmapKeyAction } from './mindmap-keys';

const press = (key: string, extra: Partial<MindmapKey> = {}): ReturnType<typeof mindmapKeyAction> =>
  mindmapKeyAction({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra });

describe('mindmapKeyAction', () => {
  it('knows the keys of the map', () => {
    expect(press('Tab')).toEqual({ type: 'addChild' });
    expect(press('Enter')).toEqual({ type: 'addSibling' });
    expect(press(' ')).toEqual({ type: 'toggle' });
    expect(press('F2')).toEqual({ type: 'rename' });
    expect(press('Delete')).toEqual({ type: 'delete' });
    expect(press('Backspace')).toEqual({ type: 'delete' });
    expect(press('ArrowLeft')).toEqual({ type: 'move', direction: 'left' });
  });

  it('undoes and redoes with Cmd and Ctrl', () => {
    expect(press('z', { metaKey: true })).toEqual({ type: 'undo' });
    expect(press('Z', { ctrlKey: true, shiftKey: true })).toEqual({ type: 'redo' });
    expect(press('y', { ctrlKey: true })).toEqual({ type: 'redo' });
  });

  it('opens the topic with Cmd or Ctrl+Enter and lets go of it with Escape', () => {
    expect(press('Enter', { ctrlKey: true })).toEqual({ type: 'options' });
    expect(press('Enter', { metaKey: true })).toEqual({ type: 'options' });
    expect(press('Escape')).toEqual({ type: 'deselect' });
  });

  it('starts renaming with the typed character', () => {
    expect(press('ä')).toEqual({ type: 'rename', text: 'ä' });
    expect(press('@', { altKey: true })).toEqual({ type: 'rename', text: '@' });
  });

  it('leaves everything else to the browser', () => {
    expect(press('c', { metaKey: true })).toBeUndefined();
    expect(press('Tab', { shiftKey: true })).toBeUndefined();
    expect(press('Shift')).toBeUndefined();
    expect(press('a', { isComposing: true })).toBeUndefined();
  });
});
