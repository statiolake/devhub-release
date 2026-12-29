/**
 * An input method's composition in a field, followed by the field itself:
 * the browser says of a composition's last key only sometimes that it is one
 * (`isImeComposing`).
 */

import { useMemo, useRef, type RefObject } from "react";

export interface CompositionHandlers {
  readonly onCompositionStart: () => void;
  readonly onCompositionEnd: () => void;
}

/** Whether one is under way, and what the field is spread with to tell. */
export function useComposing(): readonly [
  RefObject<boolean>,
  CompositionHandlers,
] {
  const composing = useRef(false);
  const handlers = useMemo(
    () => ({
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: () => {
        composing.current = false;
      },
    }),
    [],
  );
  return [composing, handlers];
}
