/**
 * The pointer's shape over a grids' layer and its cells: on the layer for
 * what is between the canvases, and through `--grid-pointer` for the
 * canvases, whose own is the I-beam (`grid.css`). Empty: the I-beam.
 */
export function pointerShape(layer: HTMLElement, shape: string): void {
  if (layer.style.cursor === shape) return;
  layer.style.cursor = shape;
  if (shape === "") layer.style.removeProperty("--grid-pointer");
  else layer.style.setProperty("--grid-pointer", shape);
}
