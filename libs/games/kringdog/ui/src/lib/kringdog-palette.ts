/**
 * The seat colours, defined once (R11): `.kd-fill-<n>`, `.kd-stroke-<n>` (SVG) and `.kd-border-<n>` classes
 * for the real seat `n`; add to a component's `styles`. Each seat takes a theme role, with a fixed fallback
 * for a theme that lacks it. A host overrides a colour by setting `--kd-seat-<n>` on any ancestor; nothing
 * sets those variables, so an override always wins. Written out as one literal because Angular reads
 * `styles` at compile time.
 */
export const KRINGDOG_SEAT_CSS = `
  .kd-fill-0 { fill: var(--kd-seat-0, var(--ion-color-tertiary, #2f6fd6)); }
  .kd-fill-1 { fill: var(--kd-seat-1, var(--ion-color-danger, #d64545)); }
  .kd-fill-2 { fill: var(--kd-seat-2, var(--ion-color-success, #2e9e5b)); }
  .kd-fill-3 { fill: var(--kd-seat-3, var(--ion-color-warning, #e0a020)); }
  .kd-stroke-0 { stroke: var(--kd-seat-0, var(--ion-color-tertiary, #2f6fd6)); }
  .kd-stroke-1 { stroke: var(--kd-seat-1, var(--ion-color-danger, #d64545)); }
  .kd-stroke-2 { stroke: var(--kd-seat-2, var(--ion-color-success, #2e9e5b)); }
  .kd-stroke-3 { stroke: var(--kd-seat-3, var(--ion-color-warning, #e0a020)); }
  .kd-border-0 { border-color: var(--kd-seat-0, var(--ion-color-tertiary, #2f6fd6)); }
  .kd-border-1 { border-color: var(--kd-seat-1, var(--ion-color-danger, #d64545)); }
  .kd-border-2 { border-color: var(--kd-seat-2, var(--ion-color-success, #2e9e5b)); }
  .kd-border-3 { border-color: var(--kd-seat-3, var(--ion-color-warning, #e0a020)); }
`;
