/** Tool, property and action vocabulary shared by DrawingCanvas and DrawingToolbar (spec 1.239 §7.2). No Fabric here. */

export type DrawingTool = 'select' | 'pen' | 'eraser' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'polygon' | 'text' | 'image';

export type DrawingDash = 'solid' | 'dashed' | 'dotted';

export interface DrawingProps {
  stroke: string;
  /** '' = no fill */
  fill: string;
  strokeWidth: number;
  dash: DrawingDash;
  opacity: number;
  fontSize: number;
  snap: boolean;
  gridSize: number;
}

export const DEFAULT_DRAWING_PROPS: DrawingProps = {
  stroke: '#1f2937',
  fill: '',
  strokeWidth: 4,
  dash: 'solid',
  opacity: 1,
  fontSize: 32,
  snap: false,
  gridSize: 20,
};

export type DrawingAction =
  | 'undo' | 'redo' | 'delete' | 'duplicate' | 'front' | 'back' | 'group' | 'ungroup' | 'zoomIn' | 'zoomOut' | 'fit' | 'landscape' | 'portrait';

export const STROKE_WIDTHS = [1, 2, 4, 8, 16];
export const FONT_SIZES = [16, 24, 32, 48, 64, 96];
export const GRID_SIZES = [10, 20, 40, 80];

/** Fabric `strokeDashArray` for a dash style, scaled to the stroke width. */
export function dashArray(dash: DrawingDash, width: number): number[] | null {
  const w = Math.max(1, width);
  if (dash === 'dashed') return [w * 3, w * 2];
  if (dash === 'dotted') return [w, w * 1.5];
  return null;
}
