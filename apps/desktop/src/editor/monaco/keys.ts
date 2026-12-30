import { type BaseKeys, US_ONLY } from "../../shell/surfaces/baseKeys";
import {
  readKey as readKeyWith,
  type KeyInput,
  type KeyRead,
} from "../../model/vimKeys";

export type { KeyInput, KeyRead } from "../../model/vimKeys";

/** By the US layout while the keyboard's own is not learned. */
export function readKey(
  event: KeyInput,
  optionIsMeta: boolean,
  layout: BaseKeys = US_ONLY,
): KeyRead {
  return readKeyWith(event, optionIsMeta, layout);
}
