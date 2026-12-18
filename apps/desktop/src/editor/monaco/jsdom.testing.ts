/**
 * What jsdom lacks and a Monaco editor reads, made, for a test that runs
 * Monaco under jsdom (`buffer.test.ts`, `view.test.ts`): an editor draws on
 * a canvas. (What Monaco's services read as `load.ts` makes them, on
 * import — `CSS.escape`, `matchMedia` — every jsdom file is given by
 * `test/sharedPage.ts`.)
 */
export function monacoUnderJsdom(): void {
  // A canvas that draws nothing (Monaco's overview ruler, its pixel ratio).
  const noop = (): unknown => canvas;
  const canvas: object = new Proxy(noop, { get: () => noop });
  HTMLCanvasElement.prototype.getContext = (() => canvas) as never;
}
