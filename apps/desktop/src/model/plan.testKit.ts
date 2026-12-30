import { numberOf } from "./ids.testKit.js";
import type { Gate } from "./plan.js";

export const aGate = (over: Pick<Gate, "id"> & Partial<Gate>): Gate => ({
  number: numberOf(over.id),
  conditions: [],
  by: { kind: "party", name: "upstream maintainer" },
  createdAt: 0,
  ...over,
});
