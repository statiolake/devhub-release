/**
 * Lays a Monaco editor out when its host's box changes — on the next frame.
 *
 * Monaco's own `automaticLayout` lays out inside its `ResizeObserver`
 * callback, and a layout there resizes what is observed in the same pass:
 * Chromium reports "ResizeObserver loop completed with undelivered
 * notifications" for it. Here the observer only schedules the layout, and
 * only when the box really differs from the one last laid out.
 */
import { oncePerFrame } from "../../shell/oncePerFrame";
import { onResize } from "../../shell/onResize";

export function layoutOnResize(
  editor: { layout(): void },
  host: HTMLElement,
): () => void {
  let width = -1;
  let height = -1;
  const laying = oncePerFrame(() => {
    width = host.clientWidth;
    height = host.clientHeight;
    editor.layout();
  });
  const off = onResize([host], () => {
    if (host.clientWidth === width && host.clientHeight === height) return;
    laying.ask();
  });
  return () => {
    off();
    laying.stop();
  };
}
