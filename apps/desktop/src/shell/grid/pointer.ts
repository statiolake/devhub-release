/**
 * The pointer's shape over the terminal: on its surface for what is beside
 * the cells, and through `--grid-pointer` for the cells' canvas. Empty: the
 * canvas's own (`grid.css`).
 */
export function pointerShape(layer: HTMLElement, shape: string): void {
  if (layer.style.cursor === shape) return;
  layer.style.cursor = shape;
  if (shape === "") layer.style.removeProperty("--grid-pointer");
  else layer.style.setProperty("--grid-pointer", shape);
}
