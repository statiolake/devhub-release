import type { SuppressedEvent } from "./escalationKinds.js";

export const aSuppressedEvent = (
  over: Pick<SuppressedEvent, "by"> & Partial<SuppressedEvent>,
): SuppressedEvent => ({
  at: 0,
  event: "no_progress",
  subject: "",
  ...over,
});
