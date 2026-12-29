import type { FabricObject } from 'fabric';

import { DrawingBounds, DrawingPageSize, fitContentToPage } from '@okr/instruments-vectordraw-util';

/** The box around all objects in drawing coordinates; undefined when there are none. */
export function contentBounds(objects: FabricObject[]): DrawingBounds | undefined {
  if (objects.length === 0) return undefined;
  const boxes = objects.map((o) => o.getBoundingRect());
  const left = Math.min(...boxes.map((b) => b.left));
  const top = Math.min(...boxes.map((b) => b.top));
  return {
    left, top,
    width: Math.max(...boxes.map((b) => b.left + b.width)) - left,
    height: Math.max(...boxes.map((b) => b.top + b.height)) - top,
  };
}

/** Moves (and, if too large, scales down) the objects of a page so they stay on it when its size changes (`fitContentToPage`). */
export function moveContentToPage(objects: FabricObject[], from: DrawingPageSize, to: DrawingPageSize): void {
  const { scale, dx, dy } = fitContentToPage(contentBounds(objects), from, to);
  for (const o of objects) {
    o.set({ left: o.left * scale + dx, top: o.top * scale + dy, scaleX: o.scaleX * scale, scaleY: o.scaleY * scale });
    o.setCoords();
  }
}
