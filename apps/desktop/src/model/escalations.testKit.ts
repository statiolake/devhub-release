import { numberOf } from "./ids.testKit.js";
import type { Escalation } from "./escalations.js";

export const anEscalationRecord = (
  over: Pick<Escalation, "id" | "taskId" | "question"> & Partial<Escalation>,
): Escalation => ({
  number: numberOf(over.id),
  title: "質問",
  links: [],
  createdAt: 0,
  kind: "question",
  origin: "member",
  ...over,
});
