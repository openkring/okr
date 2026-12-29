import { MindmapDirection } from './mindmap.layout';

export type MindmapKeyAction =
  | { type: 'addChild' | 'addSibling' | 'toggle' | 'delete' | 'undo' | 'redo' | 'options' | 'deselect' }
  | { type: 'rename'; text?: string }            // `text` = the typed character replaces the name
  | { type: 'move'; direction: MindmapDirection };

export interface MindmapKey {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

const ARROWS: Readonly<Record<string, MindmapDirection>> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
};

/**
 * What a key does on the map; undefined = not ours, the browser handles it. The canvas only asks while it has the focus
 * itself, so keys typed into a field or a dialog never get here.
 */
export function mindmapKeyAction(event: MindmapKey): MindmapKeyAction | undefined {
  if (event.isComposing) return undefined;
  const isCommand = event.metaKey || event.ctrlKey;
  if (isCommand) {
    if (event.altKey) return undefined;
    if (event.key === 'Enter') return { type: 'options' };
    const letter = event.key.toLowerCase();
    if (letter === 'z') return { type: event.shiftKey ? 'redo' : 'undo' };
    if (letter === 'y' && event.ctrlKey) return { type: 'redo' };
    return undefined;
  }
  const direction = ARROWS[event.key];
  if (direction) return event.altKey ? undefined : { type: 'move', direction };
  switch (event.key) {
    case 'Tab': return event.shiftKey ? undefined : { type: 'addChild' }; // Shift+Tab leaves the map
    case 'Enter': return { type: 'addSibling' };
    case ' ': return { type: 'toggle' };
    case 'Escape': return { type: 'deselect' }; // from there Tab moves on to the buttons
    case 'F2': return { type: 'rename' };
    case 'Delete':
    case 'Backspace': return { type: 'delete' };
  }
  // Alt produces ordinary characters on a Mac (@, #, |), so it counts as typing
  return [...event.key].length === 1 ? { type: 'rename', text: event.key } : undefined;
}
