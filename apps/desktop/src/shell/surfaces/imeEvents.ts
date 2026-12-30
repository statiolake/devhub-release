import type { ImeEvent } from "../../model/ime";

export function imeEventOf(event: Event): ImeEvent {
  switch (event.type) {
    case "compositionstart":
      return { kind: "compositionstart" };
    case "compositionupdate":
    case "compositionend":
      return { kind: event.type, data: (event as CompositionEvent).data };
    case "input": {
      const { inputType, data, isComposing } = event as InputEvent;
      return { kind: "input", inputType, data, isComposing };
    }
    case "blur":
    case "focusout":
      return { kind: "reset" };
  }
  throw new Error(`ime: ${event.type} is no composition's`);
}
