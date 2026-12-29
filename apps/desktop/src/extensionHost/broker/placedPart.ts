/** What one part in one place is known by, and what is known by it too (`of`). */

import type { Caller } from "../../ipc/extensionAccess.js";
import type { PlacedPart } from "../../ipc/extensionBroker.js";

export function placedPartKey(
  { repository, role, workspace }: PlacedPart,
  ...of: readonly string[]
): string {
  return JSON.stringify([repository, role, workspace, ...of]);
}

/** The part that called. */
export const placedPartOf = ({
  extension: { repository },
  role,
  workspace,
}: Caller): PlacedPart => ({ repository, role, workspace });
