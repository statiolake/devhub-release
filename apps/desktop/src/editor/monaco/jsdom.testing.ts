/**
 * What jsdom lacks and Monaco's services read, made, for a test that runs
 * Monaco under jsdom (`buffer.test.ts`, `view.test.ts`). The first model
 * starts Monaco's services, and with them the editor features `load.ts`
 * registers: the theme service reads `CSS.escape` and the OS colour scheme
 * (`matchMedia`), and an editor draws on a canvas.
 */
export function monacoUnderJsdom(): void {
  (globalThis as { CSS?: unknown }).CSS ??= {
    escape: (v: string) => v,
  };
  window.matchMedia ??= (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })) as unknown as typeof window.matchMedia;
  // A canvas that draws nothing (Monaco's overview ruler, its pixel ratio).
  const noop = (): unknown => canvas;
  const canvas: object = new Proxy(noop, { get: () => noop });
  HTMLCanvasElement.prototype.getContext = (() => canvas) as never;
}
