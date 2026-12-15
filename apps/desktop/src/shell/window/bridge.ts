/**
 * The window's one bridge (`preload/shell.ts`): what the document may ask
 * main, typed from the contract (`ShellBridge`). Every region reads it here
 * or through the narrower view its own `client.ts` names; a page host's and
 * an Editor's requests go through the instance main made for them
 * (`pageHost(instance)`, `editor(instance)`).
 */

import type { ShellBridge } from "../../ipc/contract";
import { pageBridge } from "../bridge";

export function shellBridge(): ShellBridge {
  return pageBridge<ShellBridge>("window");
}
