/**
 * Lays a Monaco editor out when its host's box changes — on the next frame.
 *
 * Monaco's own `automaticLayout` lays out inside its `ResizeObserver`
 * callback, and a layout there resizes what is observed in the same pass:
 * Chromium reports "ResizeObserver loop completed with undelivered
 * notifications" for it. Here the observer only schedules the layout, and
 * only when the box really differs from the one last laid out.
 */
export function layoutOnResize(
  editor: { layout(): void },
  host: HTMLElement,
): () => void {
  let frame = 0;
  let width = -1;
  let height = -1;
  const observer = new ResizeObserver(() => {
    if (host.clientWidth === width && host.clientHeight === height) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      width = host.clientWidth;
      height = host.clientHeight;
      editor.layout();
    });
  });
  observer.observe(host);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
