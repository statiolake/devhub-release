/**
 * DevHub's commands for the bindings of the engines the window's document
 * owns itself (the command line with no Editor, a page host's code views), run
 * for the Workspace in view (`ShellBridge.runBoundCommand`), as an Editor
 * runs its own for its Workspace.
 */

import type { BoundCommands } from "../../editor/core/services";
import { shellBridge } from "./bridge";
import { worded } from "../failure";

export const documentCommands: BoundCommands = {
  run: (command, args) => ({
    server: "DevHub",
    what: command,
    settled: worded(shellBridge().runBoundCommand(command, args)),
    cancel: () => undefined,
  }),
};
