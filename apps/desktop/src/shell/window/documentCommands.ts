/**
 * DevHub's commands for the bindings of the engines the window's document
 * owns itself (the command line with no Editor, a right area's code views), run
 * for the Workspace in view (`ShellBridge.runBoundCommand`), as an Editor
 * runs its own for its Workspace.
 */

import type { BoundCommands } from "../../editor/core/execute";
import { shellBridge } from "./bridge";

export const documentCommands: BoundCommands = {
  run: (command, args) => ({
    server: "DevHub",
    what: command,
    settled: shellBridge().runBoundCommand(command, args),
    cancel: () => undefined,
  }),
};
