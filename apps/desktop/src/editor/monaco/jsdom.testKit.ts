/**
 * What jsdom lacks and a Monaco editor reads, made, for a test that runs
 * Monaco under jsdom (`buffer.test.ts`, `view.test.ts`): an editor draws on
 * a canvas, and measures where a line wraps by its characters' boxes. (What
 * Monaco's services read as `load.ts` makes them, on import — `CSS.escape`,
 * `matchMedia` — every jsdom file is given by `test/sharedPage.ts`.)
 */
export function monacoUnderJsdom(): void {
  // A canvas that draws nothing (Monaco's overview ruler, its pixel ratio).
  const noop = (): unknown => canvas;
  const canvas: object = new Proxy(noop, { get: () => noop });
  HTMLCanvasElement.prototype.getContext = (() => canvas) as never;
  // Every character on one row, as wide as Monaco takes one it could not
  // measure: no line wraps, and a column has a place of its own.
  Range.prototype.getClientRects = function (this: Range) {
    const from = charactersBefore(this.startContainer) + this.startOffset;
    const to = charactersBefore(this.endContainer) + this.endOffset;
    return [new DOMRect(from * CHARACTER, 0, (to - from) * CHARACTER)] as never;
  };
}

/** Monaco's width of a character when it measures none (`readFontInfo`). */
const CHARACTER = 5;

/** The characters of a line drawn before `text`'s span. */
function charactersBefore(text: Node): number {
  let count = 0;
  let span = text.parentElement?.previousSibling;
  for (; span != null; span = span.previousSibling)
    count += span.textContent?.length ?? 0;
  return count;
}
