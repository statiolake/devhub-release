/** A whole one of what `model/escalationKinds.ts` declares, for the tests that make them. */

import type { SuppressedEvent } from "./escalationKinds.js";

/** A whole `SuppressedEvent`: a test names what its case is about. */
export const aSuppressedEvent = (
  over: Pick<SuppressedEvent, "by"> & Partial<SuppressedEvent>,
): SuppressedEvent => ({
  at: 0,
  event: "no_progress",
  subject: "",
  ...over,
});
