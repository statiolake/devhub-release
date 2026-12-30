/**
 * Whether this key event's Option is Meta, by `[terminal] mac_option_is_meta`
 * (`docs/terminal-mode.md`).
 *
 * Under `"left"` one nobody saw go down counts as up, so the failure mode is a
 * composed character rather than an `ESC` nobody asked for. Any event without
 * Option forgets it, so a keyup lost to another window cannot leave it stuck.
 *
 * Off a Mac none of this matters: Alt is Meta there regardless of the setting.
 */

import type { KeyInput } from "../../model/vimKeys";
import type { MacOptionIsMeta } from "../../model/configTables/terminal";

export interface OptionKeyEvent
  extends Pick<KeyInput, "code" | "altKey">,
    Partial<Pick<KeyInput, "key">> {
  readonly type: string;
  /** With `key`: a left `Alt` with no `code` counts. */
  readonly location?: number;
}

export class OptionKeys {
  private left = false;

  /**
   * Every key event the terminal sees has to come through here — keyup included
   * — or the sides fall out of step with the keyboard.
   */
  isMeta(setting: MacOptionIsMeta, event: OptionKeyEvent): boolean {
    const leftOption =
      event.code === "AltLeft" ||
      (event.code === "" && event.key === "Alt" && event.location === 1);
    if (leftOption) this.left = event.type !== "keyup";
    if (!event.altKey) this.left = false;
    if (setting === false) return false;
    if (setting === true) return true;
    return this.left;
  }
}

/**
 * The composition a Meta key starts, kept from the page
 * (`docs/terminal-mode.md`).
 */
export class MetaComposition {
  private lastWasMeta = false;
  private dropping = false;

  get active(): boolean {
    return this.dropping;
  }

  /** Every keydown the surface sees comes here. */
  keydown(sentAsMeta: boolean): void {
    this.lastWasMeta = sentAsMeta;
  }

  /**
   * `true` when a composition or input event is to be dropped. The
   * `compositionend` that ends a dropped composition is dropped too.
   */
  drops(type: string): boolean {
    if (type === "compositionstart") this.dropping = this.lastWasMeta;
    const drop = this.dropping;
    if (type === "compositionend") this.dropping = false;
    return drop;
  }

  reset(): void {
    this.lastWasMeta = false;
    this.dropping = false;
  }
}
