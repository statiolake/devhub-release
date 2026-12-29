/**
 * A `keydown` of the Editor's page as its engine takes it: read by
 * `model/vimKeys.ts` (what is a key, a composition or nothing), with what
 * the page knows of the keyboard's physical keys.
 */

import { type BaseKeys, US_ONLY } from "../../shell/surfaces/baseKeys";
import {
  readKey as readKeyWith,
  type KeyInput,
  type KeyRead,
} from "../../model/vimKeys";

export type { KeyInput, KeyRead } from "../../model/vimKeys";

/** `model/vimKeys.ts`' `readKey`, with the US layout when none is learned. */
export function readKey(
  event: KeyInput,
  optionIsMeta: boolean,
  layout: BaseKeys = US_ONLY,
): KeyRead {
  return readKeyWith(event, optionIsMeta, layout);
}
