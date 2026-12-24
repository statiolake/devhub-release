/**
 * What an SVG says of its own size, read one way whatever holds it: the
 * element of a picture being drawn, or the text of one not parsed. What a
 * picture that says less is drawn at is its drawer's.
 */

export interface SvgSize {
  readonly width: number;
  readonly height: number;
}

export interface SvgSays {
  /** In pixels; a side it leaves out is of its shape, where it says the other and its shape. */
  readonly width: number | undefined;
  readonly height: number | undefined;
  /** Its `viewBox`: its shape. */
  readonly box: SvgSize | undefined;
}

/** `attribute`: the root's own, by name. */
export function svgSays(
  attribute: (name: string) => string | null | undefined,
): SvgSays {
  const box = boxOf(attribute("viewBox"));
  const width = length(attribute("width"));
  const height = length(attribute("height"));
  return {
    box,
    width:
      width ??
      (box && height !== undefined
        ? (height * box.width) / box.height
        : undefined),
    height:
      height ??
      (box && width !== undefined
        ? (width * box.height) / box.width
        : undefined),
  };
}

/** A length: a plain number or pixels, nothing else (Mermaid writes `width="100%"`). */
function length(value: string | null | undefined): number | undefined {
  const match = /^\s*([0-9]*\.?[0-9]+)\s*(?:px)?\s*$/u.exec(value ?? "");
  const number = Number(match?.[1]);
  return number > 0 ? number : undefined;
}

function boxOf(value: string | null | undefined): SvgSize | undefined {
  const parts = value
    ?.trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (parts?.length !== 4 || !parts.every(Number.isFinite)) return undefined;
  const [, , width, height] = parts as [number, number, number, number];
  return width > 0 && height > 0 ? { width, height } : undefined;
}
