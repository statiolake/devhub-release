/**
 * The Editor page's bridge. See `EditorBridge` in `ipc/contract.ts` for what
 * is on it, and `preload/editor.ts` for what puts it there.
 */

import type { EditorBridge } from "../../ipc/contract";
import { pageBridge } from "../../shell/bridge";

export function devhub(): EditorBridge {
  return pageBridge<EditorBridge>("editor");
}
