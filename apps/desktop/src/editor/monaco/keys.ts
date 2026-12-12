/**
 * A `keydown` as the Editor's engine takes it (`docs/editor.md` "Keys: what
 * reaches Monaco"): one `Key` in the canonical Vim notation of
 * `core/keys.ts`, the key names shared with the Neovim page.
 *
 * Pure: it is handed what a `keydown` says, whether Option is Meta for this
 * key (`[terminal] mac_option_is_meta`, as for DevHub's terminals and the
 * Neovim page) and what each physical key types without Option
 * (`surfaces/baseKeys.ts`), and answers:
 *
 * - `{ kind: "key", key }`: give `key` to the engine;
 * - `{ kind: "compose" }`: the key belongs to an IME composition or a dead
 *   key (`isComposing`, `Process`, `Dead`, keyCode 229). The capture
 *   listener lets it through to Monaco's textarea, which is writable only in
 *   insert and replace mode;
 * - `{ kind: "none" }`: a lone modifier. The listener swallows it like every
 *   other key, and the engine never hears of it.
 *
 * Unlike the Neovim page, a printable key is a key here (`j`, `A`, `" "`):
 * nothing arrives as text through the textarea outside a composition, and in
 * insert mode the engine types it through Monaco's own `type` command.
 */

import { BaseKeys } from "../../shell/surfaces/baseKeys";
import {
  readKey as readKeyWith,
  type KeyInput,
  type KeyRead,
} from "../../model/vimKeys";

export type { KeyInput, KeyRead } from "../../model/vimKeys";

/** No layout learned: what `code` says, the US layout. */
const US_ONLY = new BaseKeys();

/** `model/vimKeys.ts`' `readKey`, with the US layout when none is learned. */
export function readKey(
  event: KeyInput,
  optionIsMeta: boolean,
  layout: BaseKeys = US_ONLY,
): KeyRead {
  return readKeyWith(event, optionIsMeta, layout);
}
