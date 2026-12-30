import { aWorkspaceId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import { sidebarWorkspaces } from "./sidebarOrder.js";
import { localWorkspace, scratchModel } from "./workspaces.testKit.js";

const OPENED = aWorkspaceId("550e8400-e29b-41d4-a716-4466554400a1");
const BY_ORCHESTRATOR = aWorkspaceId("550e8400-e29b-41d4-a716-4466554400a2");
const MANAGED = aWorkspaceId("550e8400-e29b-41d4-a716-4466554400a3");

function world() {
  const model = scratchModel();
  model.addWorkspace(localWorkspace("/src/mine", OPENED));
  const quiet = localWorkspace("/src/orch", BY_ORCHESTRATOR);
  quiet.setPinned(false);
  model.addWorkspace(quiet);
  const managed = localWorkspace("/src/managed", MANAGED);
  managed.setPinned(false);
  managed.setManaged(true);
  model.addWorkspace(managed);
  return model;
}

const rowIds = (model: ReturnType<typeof world>) =>
  sidebarWorkspaces(model.snapshot()).rows.map((one) => one.id);

describe("the Sidebar lists what the person opened", () => {
  it("leaves out a Workspace nobody opened explicitly, managed or not", () => {
    const model = world();
    expect(rowIds(model)).toEqual([OPENED]);
    expect(model.snapshot().workspaces.map((one) => one.id)).toContain(
      BY_ORCHESTRATOR,
    );
  });

  it("keeps a managed Workspace in the orchestrator's section", () => {
    const sides = sidebarWorkspaces(world().snapshot());
    expect(sides.managed.map((one) => one.id)).toEqual([MANAGED]);
  });

  it("lists it once the person opens it explicitly, and keeps it", () => {
    const model = world();
    model.pinWorkspace(BY_ORCHESTRATOR);
    model.pinWorkspace(MANAGED);
    expect(rowIds(model)).toEqual([OPENED, BY_ORCHESTRATOR, MANAGED]);
    const revision = model.snapshot().revision;
    model.pinWorkspace(MANAGED);
    expect(model.snapshot().revision).toBe(revision);
  });
});

describe("closing is letting go of the person's reference", () => {
  it("unpins a Workspace the orchestrator also holds, and leaves it open under the Orchestrator row", () => {
    const model = world();
    model.pinWorkspace(MANAGED);
    expect(rowIds(model)).toContain(MANAGED);
    model.unpinWorkspace(MANAGED);
    expect(rowIds(model)).not.toContain(MANAGED);
    expect(model.workspace(MANAGED)?.managed).toBe(true);
    expect(
      sidebarWorkspaces(model.snapshot()).managed.map((one) => one.id),
    ).toEqual([MANAGED]);
  });
});
