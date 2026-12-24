/**
 * Whether a field that was blurred still has the keys in its document: only
 * its window lost them (another app is in front).
 */
export const windowBlurred = (field: Element): boolean =>
  document.activeElement === field;
