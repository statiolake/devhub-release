/**
 * A right area's bridge. See `SideBridge` in `ipc/contract.ts` for what is
 * on it, and `preload/side.ts` for what puts it there.
 */

import type { SideBridge } from "../../ipc/contract";
import { pageBridge } from "../bridge";

export function devhub(): SideBridge {
  return pageBridge<SideBridge>("side");
}
