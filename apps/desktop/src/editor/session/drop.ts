/**
 * The files dropped beside the first one (`docs/editor.md`, "Files dropped on
 * the Editor"). Folders and a remote Workspace are told apart before
 * (`page/drops.ts`).
 */

import { machineFile } from "../../model/workspaceFile";
import { addBuffer } from "./buffers";
import { andThen, ok, type SessionStep } from "./model";

export function listDropped(
  opened: SessionStep,
  rest: readonly string[],
): SessionStep {
  return rest.reduce(
    (now, path) =>
      andThen(now, (s) => ok(addBuffer(s, machineFile(path)).session)),
    opened,
  );
}
