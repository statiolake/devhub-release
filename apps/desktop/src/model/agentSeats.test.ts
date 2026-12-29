import { expect, it } from "vitest";
import { agentPaneId } from "./agentSeats.js";
import { agentIdWritten } from "./ids.js";
import { isPageId } from "./pageId.js";

it("gives a pane's id for every Agent's id there can be, the same each time", () => {
  const ids = [
    "550e8400-e29b-41d4-a716-ffffffffffff",
    "550e8400-e29b-41d4-a716-000000000000",
    // Any word a file may hold (`agentIdWritten`).
    "s1",
    "claude",
    "エージェント",
  ].map((id) => agentIdWritten(id)!);
  const panes = ids.map(agentPaneId);
  expect(panes.every(isPageId)).toBe(true);
  expect(new Set(panes).size).toBe(ids.length);
  expect(ids.map(agentPaneId)).toEqual(panes);
});
