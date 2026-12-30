/**
 * A key the person pressed in a terminal, in DevHub's one key notation
 * (`model/vimKeys.ts`): the keydown is read as every other surface reads it
 * (`readKey`), and what differs in a terminal is here. The page says which
 * key it was; how a program is told of it is the PTY's to say
 * (`main/pty/tmux/input.ts`).
 *
 * Cmd chords are DevHub's or the system's, never the terminal's, except
 * Ghostty's editing bindings (`EDITING_KEYS`).
 */

import { isImeComposing } from "../../../model/ime";
import type { MacOptionIsMeta } from "../../../model/configTables/terminal";
import {
  keyParts,
  readKey,
  withoutModifier,
  type Key,
  type KeyInput,
} from "../../../model/vimKeys";
import { BaseKeys, US_ONLY } from "../../surfaces/baseKeys";
import {
  MetaComposition,
  OptionKeys,
  type OptionKeyEvent,
} from "../../surfaces/optionKey";
import { typesCharacter } from "../../../model/keyPress";

export interface KeyLike
  extends KeyInput,
    Partial<Pick<OptionKeyEvent, "type" | "location">> {}

/**
 * Ghostty's macOS editing bindings, exactly their modifiers, either Option,
 * whatever the setting: an arrow is a chord with it in any (`readKey`).
 */
const EDITING_KEYS: Readonly<Record<Key, Key>> = {
  "<D-Left>": "<C-a>",
  "<D-Right>": "<C-e>",
  "<D-BS>": "<C-u>",
  "<M-Left>": "<M-b>",
  "<M-Right>": "<M-f>",
};

/**
 * The key of a keydown, or `undefined` when it is not the terminal's (a bare
 * modifier, a Cmd chord, a key the IME is composing). `meta`: Option is Meta
 * for this key (`OptionKeys`); `layout` says what a physical key types
 * without Option (`baseKeys.ts`), US when absent.
 */
export function terminalKey(
  event: KeyLike,
  meta: boolean,
  layout: BaseKeys = US_ONLY,
): Key | undefined {
  // No editing binding is Cmd with a character: given up before it is read.
  if (event.metaKey && typesCharacter(event.key)) return undefined;
  const read = readKey(event, meta, layout);
  if (read.kind !== "key") return undefined;
  return EDITING_KEYS[read.key] ?? programKey(event, read.key);
}

/** The key itself, as a program is told of it; a Cmd chord is none. */
function programKey(event: KeyLike, key: Key): Key | undefined {
  if (event.metaKey) return undefined;
  // Ctrl with a letter is the letter's control character, Shift or not.
  const { modifiers, char } = keyParts(key);
  return modifiers.has("C") && /^[a-z]$/u.test(char ?? "")
    ? withoutModifier(key, "S")
    : key;
}

/**
 * A key typed while the composition a Meta dead key started is being dropped,
 * by its physical key (`docs/terminal-mode.md`, "The Option key"): macOS has
 * already composed its `key` (`ñ` for Option+N then n).
 */
function physicalKey(event: KeyLike, layout: BaseKeys): Key | undefined {
  const read = readKey(
    {
      key: event.key,
      code: event.code,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      altKey: true,
    },
    true,
    layout,
  );
  if (read.kind !== "key") return undefined;
  const chord = programKey(event, read.key);
  return chord === undefined ? undefined : withoutModifier(chord, "M");
}

/**
 * A terminal's keyboard: each keydown as the key to send
 * (`docs/terminal-mode.md`, "The Option key").
 *
 * Option as Meta is decided before the composition check: Chromium may hand an
 * Option chord to the input method (a dead key: `key` "Dead", keyCode 229) and
 * it is still Meta.
 */
export class TerminalKeys {
  readonly layout = new BaseKeys();
  private readonly option = new OptionKeys();
  private readonly composition = new MetaComposition();

  /** The key of a keydown; `undefined`: the page's (text, an IME). */
  keydown(event: KeyLike, setting: MacOptionIsMeta): Key | undefined {
    const meta = this.option.isMeta(setting, optionEvent("keydown", event));
    const optionMeta = meta && event.altKey;
    const dropping = this.composition.active;
    if (!optionMeta && !dropping) {
      this.layout.learn(event);
      if (isImeComposing(event)) {
        this.composition.keydown(false);
        return undefined;
      }
    }
    // An IME's composition in flight keeps every key, Option's too.
    if (optionMeta && !dropping && event.isComposing === true) return undefined;
    this.composition.keydown(optionMeta);
    return dropping && !optionMeta
      ? physicalKey(event, this.layout)
      : terminalKey(event, meta, this.layout);
  }

  keyup(event: KeyLike, setting: MacOptionIsMeta): void {
    this.option.isMeta(setting, optionEvent("keyup", event));
  }

  drops(type: string): boolean {
    return this.composition.drops(type);
  }

  get dropping(): boolean {
    return this.composition.active;
  }

  reset(): void {
    this.composition.reset();
  }
}

/** A DOM event's own fields: its getters do not survive a spread. */
function optionEvent(type: string, event: KeyLike): OptionKeyEvent {
  return {
    type,
    code: event.code,
    altKey: event.altKey,
    key: event.key,
    ...(event.location === undefined ? {} : { location: event.location }),
  };
}
