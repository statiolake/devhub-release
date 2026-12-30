/**
 * The keys of every field in a GUI Agent where something is written to send
 * (docs/agent-gui.md, "Keys"). Return is a new line, as it is in any text: a
 * message is often several lines, and a stray Return must not send half of one.
 *
 * A key held down sends once: the presses it repeats are not the person's.
 *
 * A field's own keys — the composer's command list and history, Esc giving up
 * an edit — are asked after the send key, and only about keys the input method
 * has let go. What neither has a use for may page what is read over the field
 * (`pageKeys.ts`).
 */

import { useComposing, type CompositionHandlers } from "../useComposing";
import { type KeyboardEvent } from "react";
import { isImeComposing } from "../../model/ime";
import { submitsField } from "../../editor/page/personKeymap";
import { turnPage } from "./pageKeys";

export interface MessageKeys<T extends HTMLElement>
  extends CompositionHandlers {
  readonly onKeyDown: (event: KeyboardEvent<T>) => void;
}

/**
 * The keys for one field, or for several of which one has the keyboard at a
 * time: `send` is what `field:submit` does, and `own` the field's other keys.
 */
export function useMessageKeys<T extends HTMLElement = HTMLTextAreaElement>(
  send: () => void,
  own?: (event: KeyboardEvent<T>) => void,
): MessageKeys<T> {
  const [composing, composition] = useComposing();
  return {
    onKeyDown: (event) => {
      if (isImeComposing(event.nativeEvent, composing.current)) return;
      if (submitsField(event.nativeEvent)) {
        event.preventDefault();
        if (!event.repeat) send();
        return;
      }
      own?.(event);
      if (event.isDefaultPrevented()) return;
      if (turnPage(event, event.currentTarget)) event.preventDefault();
    },
    ...composition,
  };
}
