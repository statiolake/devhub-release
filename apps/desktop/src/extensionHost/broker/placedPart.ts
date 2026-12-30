/**
 * The key of one part in one place, and of a thing of it, named by `of`.
 */

import type { Caller } from "../../ipc/extensionAccess.js";
import type { PlacedPart } from "../../ipc/extensionBroker.js";

export function placedPartKey(
  { repository, role, workspace }: PlacedPart,
  ...of: readonly string[]
): string {
  return JSON.stringify([repository, role, workspace, ...of]);
}

export const placedPartOf = ({
  extension: { repository },
  role,
  workspace,
}: Caller): PlacedPart => ({ repository, role, workspace });
