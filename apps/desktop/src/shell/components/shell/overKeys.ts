/**
 * The keys of what stands over the page and closes by itself (a panel, a
 * picture opened large, a phone's sheet); `own` has the rest.
 */

import type { KeyboardEvent } from "react";
import { isImeComposing } from "../../../model/ime";
import { keepsTabWithin } from "../../accessibility/tabStops";
import { leavesBy } from "./leavesBy";

export function overKeys(
  event: KeyboardEvent<HTMLElement>,
  close: () => void,
  own?: (event: KeyboardEvent<HTMLElement>) => void,
): void {
  if (isImeComposing(event.nativeEvent)) return;
  if (leavesBy(event)) close();
  else if (!keepsTabWithin(event)) own?.(event);
}
