/**
 * The Keep awake switch, as the model keeps it: off at every start, one
 * switch for the app, said in the snapshot, and never carried across a
 * restart.
 */

import { describe, expect, it } from "vitest";
import { scratchModel } from "./workspaces.testKit.js";
import { hydrateModel } from "./stateProjection.js";
import { Workspace } from "./workspace.js";
import { workspaceId } from "./ids.js";
import { workspaceLocation } from "./location.js";
import { stateFromSnapshot } from "./state.testKit.js";

describe("Keep awake", () => {
  it("starts off, and says each flip in the snapshot", () => {
    const m = scratchModel();
    expect(m.snapshot().keepAwake).toBe(false);
    const before = m.snapshot().revision;
    expect(m.setKeepAwake(true)).toBe(true);
    expect(m.snapshot().keepAwake).toBe(true);
    expect(m.snapshot().revision).toBeGreaterThan(before);
    expect(m.setKeepAwake(true)).toBe(false);
    expect(m.setKeepAwake(false)).toBe(true);
    expect(m.snapshot().keepAwake).toBe(false);
  });

  it("is not carried across a restart", () => {
    const m = scratchModel();
    m.setKeepAwake(true);
    const state = stateFromSnapshot(m.snapshot());
    const restored = hydrateModel(
      JSON.parse(JSON.stringify(state)) as typeof state,
      new Workspace(
        workspaceId("550e8400-e29b-41d4-a716-4466554400ff"),
        workspaceLocation({ kind: "local", path: "/x" }),
      ),
    );
    expect(restored.snapshot().keepAwake).toBe(false);
  });
});
