/**
 * The character a physical key types *without* Option, for an Option chord that
 * is Meta (`docs/terminal-mode.md`). `code` names positions by the US layout:
 * `BracketLeft` is `[` there but `@` on a JIS keyboard, and `KeyQ` is `a` on
 * AZERTY.
 *
 * A keydown without Option, Control or Cmd (`learn`), Shift included, is exact
 * for the layout in use, and follows an input source switch as soon as the key
 * is typed once. The Keyboard Map API has the unshifted characters only; it is
 * asked when the surface mounts and whenever it takes focus (`loadLayout`).
 *
 * JIS's ¥ key (`IntlYen`) is `\` under Meta, as Option+¥ types `\` there and as
 * xterm.js (keyCode 220) and Terminal.app read it: a terminal has no `M-¥`.
 */

import { isChord, letterOfCode, typesCharacter } from "../../model/keyPress";
import { isImeComposing } from "../../model/ime";
import type { KeyInput } from "../../model/vimKeys";

/** `code` → [unshifted, shifted] on a US layout. */
const US: Readonly<Record<string, readonly [string, string]>> = {
  Digit1: ["1", "!"],
  Digit2: ["2", "@"],
  Digit3: ["3", "#"],
  Digit4: ["4", "$"],
  Digit5: ["5", "%"],
  Digit6: ["6", "^"],
  Digit7: ["7", "&"],
  Digit8: ["8", "*"],
  Digit9: ["9", "("],
  Digit0: ["0", ")"],
  Minus: ["-", "_"],
  Equal: ["=", "+"],
  BracketLeft: ["[", "{"],
  BracketRight: ["]", "}"],
  Backslash: ["\\", "|"],
  IntlBackslash: ["§", "±"],
  Semicolon: [";", ":"],
  Quote: ["'", '"'],
  Comma: [",", "<"],
  Period: [".", ">"],
  Slash: ["/", "?"],
  Backquote: ["`", "~"],
  // JIS: ¥ (Shift: |) and ろ (_), where no US key is.
  IntlYen: ["\\", "|"],
  IntlRo: ["_", "_"],
};

export interface LayoutMapSource {
  getLayoutMap(): Promise<ReadonlyMap<string, string>>;
}

export class BaseKeys {
  /** `code` + Shift → what a keydown without Option said it types. */
  private readonly typed = new Map<string, string>();
  private layout: ReadonlyMap<string, string> = new Map();
  /** The layout types what US does on every key US has: its Shift is US's. */
  private usLike = true;

  learn(event: KeyInput): void {
    if (isChord(event)) return;
    if (isImeComposing(event)) return;
    if (!typesCharacter(event.key) || event.code === "") return;
    this.typed.set(slot(event.code, event.shiftKey), event.key);
  }

  adopt(layout: ReadonlyMap<string, string>): void {
    this.layout = layout;
    this.usLike = [...layout].every(
      ([code, character]) =>
        US[code] === undefined || US[code][0] === character,
    );
  }

  async loadLayout(source: LayoutMapSource | undefined): Promise<void> {
    if (source === undefined) return;
    try {
      this.adopt(await source.getLayoutMap());
    } catch {
      // No API, or a page without focus: what was known stays.
    }
  }

  /**
   * The character `code` types without Option; `undefined` when that is not
   * known (a key no layout names, or a non-letter whose Shift this layout has
   * not shown yet — ask again without Shift).
   */
  base(code: string, shift: boolean): string | undefined {
    if (code === "Space") return " ";
    const layout = this.fromLayout(code, shift);
    if (layout === null) return undefined;
    const found =
      this.typed.get(slot(code, shift)) ??
      layout ??
      US[code]?.[shift ? 1 : 0] ??
      usLetterOrDigit(code, shift);
    if (found === undefined) return undefined;
    if (found === "¥" || found === "￥") return "\\";
    return caseOf(found, shift);
  }

  /**
   * From the layout: `undefined` when it does not know the key, `null` when
   * it knows the key but not what Shift makes of it.
   */
  private fromLayout(code: string, shift: boolean): string | null | undefined {
    if (this.typed.has(slot(code, shift))) return undefined;
    const unshifted =
      this.typed.get(slot(code, false)) ?? this.layout.get(code);
    if (unshifted === undefined) return undefined;
    if (!shift) return unshifted;
    // Shift of a letter is its capital. Shift of anything else is only known
    // where the layout agrees with US there.
    if (unshifted.toUpperCase() !== unshifted.toLowerCase()) {
      return unshifted.toUpperCase();
    }
    // JIS's ¥ key: Shift+¥ is `|` on every layout that has it.
    if (code === "IntlYen") return "|";
    const us = US[code];
    return this.usLike && us !== undefined && us[0] === unshifted
      ? us[1]
      : null;
  }
}

function slot(code: string, shift: boolean): string {
  return `${code}${shift ? "+S" : ""}`;
}

function usLetterOrDigit(code: string, shift: boolean): string | undefined {
  const letter = letterOfCode(code);
  if (letter !== undefined) return shift ? letter : letter.toLowerCase();
  const digit = /^Numpad([0-9])$/.exec(code);
  if (digit !== null) return digit[1];
  return undefined;
}

/** A letter's case is Shift's, whatever Caps Lock or a learned capital said. */
function caseOf(character: string, shift: boolean): string {
  if (!typesCharacter(character)) return character;
  const lower = character.toLowerCase();
  const upper = character.toUpperCase();
  if (lower === upper || [...upper].length !== 1) return character;
  return shift ? upper : lower;
}

export function layoutMapSource(): LayoutMapSource | undefined {
  const keyboard = (
    globalThis.navigator as { keyboard?: Partial<LayoutMapSource> } | undefined
  )?.keyboard;
  return typeof keyboard?.getLayoutMap === "function"
    ? (keyboard as LayoutMapSource)
    : undefined;
}

export const US_ONLY = new BaseKeys();
