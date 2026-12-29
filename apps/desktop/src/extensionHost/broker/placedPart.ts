/** What one part in one place is known by, and what is known by it too (`of`). */

import type { PlacedPart } from "../../ipc/extensionBroker.js";

export function placedPartKey(
  { repository, role, workspace }: PlacedPart,
  ...of: readonly string[]
): string {
  return JSON.stringify([repository, role, workspace, ...of]);
}
