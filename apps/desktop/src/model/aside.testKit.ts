import type { Aside } from "./aside.js";

export const anAside = (over: Partial<Aside> = {}): Aside => ({
  id: "aside-1",
  question: "Which file?",
  by: undefined,
  at: 1,
  outcome: undefined,
  ...over,
});
