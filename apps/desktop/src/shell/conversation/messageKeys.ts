/**
 * The keys of every field in a GUI Agent where something is written to send:
 * the composer, a waiting message being changed, a message to a subagent, and
 * an answer typed into a request.
 *
 * One rule for all of them. Return, with Shift or without, is a new line, as
 * it is in any text: a message is often several lines, and a stray Return
 * must not send half of one. The `field` place's `field:submit` sends — or
 * saves, or answers: whatever the field's own button does
 * (`editor/page/personKeymap.ts` `submitsField`: ⌘Return on the Mac,
 * Ctrl+Enter on Windows and Linux).
 *
 * A key held down sends once: the presses it repeats are not the person's.
 *
 * A key pressed while an input method is still composing is the input
 * method's: it neither sends nor reaches the field's own keys, so Return
 * confirms the conversion and nothing else.
 *
 * A field may have keys of its own — the composer's command list and history,
 * Esc giving up an edit. They are asked after the send key, and only about
 * keys the input method has let go.
 *
 * What neither has a use for may page what is read over the field
 * (`pageKeys.ts`).
 */

import { useRef, type KeyboardEvent } from "react";
import { isImeComposing } from "../../model/ime";
import { submitsField } from "../../editor/page/personKeymap";
import { turnPage } from "./pageKeys";

/** What a field needs to be spread with for these keys to be its keys. */
export interface MessageKeys<T extends HTMLElement> {
  readonly onKeyDown: (event: KeyboardEvent<T>) => void;
  readonly onCompositionStart: () => void;
  readonly onCompositionEnd: () => void;
}

/**
 * The keys for one field, or for several of which one has the keyboard at a
 * time: `send` is what `field:submit` does, and `own` the field's other keys.
 */
export function useMessageKeys<T extends HTMLElement = HTMLTextAreaElement>(
  send: () => void,
  own?: (event: KeyboardEvent<T>) => void,
): MessageKeys<T> {
  const composing = useRef(false);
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
    onCompositionStart: () => {
      composing.current = true;
    },
    onCompositionEnd: () => {
      composing.current = false;
    },
  };
}
