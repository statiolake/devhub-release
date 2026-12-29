/** A whole one of what `model/escalations.ts` declares, for the tests that make them. */

import type { Escalation } from "./escalations.js";

/** A whole `Escalation`: a test names what its case is about. */
export const anEscalationRecord = (
  over: Pick<Escalation, "id" | "taskId" | "question"> & Partial<Escalation>,
): Escalation => ({
  title: "質問",
  links: [],
  createdAt: 0,
  kind: "question",
  origin: "member",
  ...over,
});
