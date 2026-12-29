/** Whether the pointer is a finger's: a touch screen, as `@media (pointer: coarse)` in a stylesheet. */
export function coarsePointer(): boolean {
  return (
    typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches
  );
}

/** Whether a finger made `event` (a click and a context menu are pointer events too). */
export const byFinger = (event: object): boolean =>
  "pointerType" in event && event.pointerType === "touch";
