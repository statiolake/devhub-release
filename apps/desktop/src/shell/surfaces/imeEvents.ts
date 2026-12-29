import type { ImeEvent } from "../../model/ime";

/** What `event`, a composition's or an input's in a textarea, tells: a blur, that the composition is over. */
export function imeEventOf(event: Event): ImeEvent {
  switch (event.type) {
    case "compositionstart":
      return { type: "compositionstart" };
    case "compositionupdate":
    case "compositionend":
      return { type: event.type, data: (event as CompositionEvent).data };
    case "input": {
      const { inputType, data, isComposing } = event as InputEvent;
      return { type: "input", inputType, data, isComposing };
    }
    case "blur":
    case "focusout":
      return { type: "reset" };
  }
  throw new Error(`ime: ${event.type} is no composition's`);
}
