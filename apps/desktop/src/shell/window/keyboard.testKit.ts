import { installPageKeyboard } from "./keyboard";

/** The page's keyboard with a main that says nothing and is not listened to, but for what is `given`. */
export const pageKeyboard = (
  given: Partial<Parameters<typeof installPageKeyboard>[0]> = {},
): (() => void) =>
  installPageKeyboard({
    onPlaceKeyboard: () => () => undefined,
    onBrowserPageFocus: () => () => undefined,
    documentTookKeys: () => undefined,
    contentFocused: () => undefined,
    keyboardLanded: () => undefined,
    keyboardChecked: () => undefined,
    ...given,
  });
