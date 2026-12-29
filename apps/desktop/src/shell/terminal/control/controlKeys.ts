/**
 * A key the person pressed in a terminal, in DevHub's one key notation
 * (`model/vimKeys.ts`): the keydown is read as every other surface reads it
 * (`readKey`), and what differs in a terminal is here. The page says which
 * key it was; how a program is told of it is the PTY's to say
 * (`main/pty/tmux/input.ts`).
 *
 * Option is Meta per `[terminal] mac_option_is_meta` (`optionKey.ts`): when
 * it is, Option+x is `<M-x>`, by the physical key read through the layout
 * (`baseKeys.ts`); when it is not, the character the layout puts on Option
 * is the key. Cmd chords are DevHub's or the system's, never the terminal's,
 * except Ghostty's editing bindings (below).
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

export interface KeyLike
  extends KeyInput,
    Partial<Pick<OptionKeyEvent, "type" | "location">> {}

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
  const editing = editingKey(event);
  if (editing !== undefined) return editing;
  if (event.metaKey) return undefined;
  const read = readKey(event, meta, layout);
  if (read.kind !== "key") return undefined;
  // Ctrl with a letter is the letter's control character, Shift or not.
  const { modifiers, char } = keyParts(read.key);
  return modifiers.has("C") && /^[a-z]$/u.test(char ?? "")
    ? withoutModifier(read.key, "S")
    : read.key;
}

/**
 * A key by its physical key: one typed while the composition a Meta dead key
 * started is being dropped, whose `key` macOS has already composed (`ñ` for
 * Option+N then n). Read as the Meta chord it would be, without its Meta.
 */
function physicalKey(event: KeyLike, layout: BaseKeys): Key | undefined {
  const chord = terminalKey(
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
  return chord === undefined ? undefined : withoutModifier(chord, "M");
}

/**
 * Ghostty's macOS editing bindings, exactly their modifier sets: Cmd+Left
 * `<C-a>`, Cmd+Right `<C-e>`, Cmd+Backspace `<C-u>`, Option+Left `<M-b>` and
 * Option+Right `<M-f>`, either Option, whatever the setting.
 */
function editingKey(event: KeyLike): Key | undefined {
  if (event.shiftKey || event.ctrlKey) return undefined;
  if (event.metaKey && !event.altKey) {
    if (event.key === "ArrowLeft") return "<C-a>";
    if (event.key === "ArrowRight") return "<C-e>";
    if (event.key === "Backspace") return "<C-u>";
    return undefined;
  }
  if (event.altKey && !event.metaKey) {
    if (event.key === "ArrowLeft") return "<M-b>";
    if (event.key === "ArrowRight") return "<M-f>";
  }
  return undefined;
}

/**
 * A terminal's keyboard: each keydown as the key to send,
 * Option as Meta per the setting and by the physical key, and the
 * composition a Meta dead key starts kept from the pane.
 *
 * Option as Meta is decided before the composition check: Chromium may hand
 * an Option chord to the input method (a dead key: `key` "Dead", keyCode
 * 229) and it is still Meta. A composition such a key starts is dropped,
 * and the keys typed during it are named here by their physical key — the
 * next Meta chord (Option+N then Option+P is `<M-n>`, `<M-p>`), or the plain key
 * that would have committed the mark (Option+N then n is `<M-n>`, `n`). An
 * IME's composition, and one the right Option starts under `"left"`, are
 * untouched.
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

  /**
   * A composition or input event: `true` when it belongs to a Meta key's
   * composition and is to be dropped (`MetaComposition`).
   */
  drops(type: string): boolean {
    return this.composition.drops(type);
  }

  /** Whether a Meta key's composition is being dropped now. */
  get dropping(): boolean {
    return this.composition.active;
  }

  /** Focus lost: whatever composition was in flight is over. */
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
