/**
 * A disabled control takes nothing, the keyboard included.
 *
 * A press on a disabled button is a press on something that cannot take
 * focus, and Chromium answers such a press by taking focus from whatever
 * had it: the terminal the person was typing in lost its keys to a Back
 * arrow that could not go anywhere. Cancelled on `mousedown`, where focus
 * moves, for every disabled control of the document at once.
 */
export function installDisabledControlGuard(target: Document): () => void {
  const onDown = (event: MouseEvent) => {
    const at = event.target;
    if (!(at instanceof Element)) return;
    if (at.closest(":disabled, [aria-disabled='true']") === null) return;
    event.preventDefault();
  };
  target.addEventListener("mousedown", onDown, true);
  return () => {
    target.removeEventListener("mousedown", onDown, true);
  };
}
