/** A model is always made with its Scratch. */

import { aConfirmationId, anAgentId, aWorkspaceId } from "./ids.testKit.js";
import { drawnWorkspaceOrder } from "./drawnOrder.js";
import { randomUUID } from "node:crypto";
import type { AppSnapshotWire } from "../ipc/appShell.js";
import { AppModel } from "./appModel.js";
import { AppCoordinator, type DrawnOrder, type Mint } from "./coordinator.js";
import { type WorkspaceId } from "./ids.js";
import { Workspace } from "./workspace.js";
import { workspaceLocation } from "./location.js";
import { type AppReadiness } from "./intents.js";
import { snapshotWire } from "../main/shell/snapshotWire.js";

/** Not a real folder; nothing touches it. */
export const SCRATCH_PATH = "/scratch-test/junk/20260923";

export function localWorkspace(
  path: string,
  id: string = randomUUID(),
): Workspace {
  const workspace = new Workspace(
    aWorkspaceId(id),
    workspaceLocation({ kind: "local", path }),
  );
  // The person's: listed.
  workspace.setPinned(true);
  return workspace;
}

export function scratchWorkspace(path: string = SCRATCH_PATH): Workspace {
  return localWorkspace(path);
}

export function scratchModel(path: string = SCRATCH_PATH): AppModel {
  return new AppModel(scratchWorkspace(path));
}

/** As the pages are sent it, git having answered about none of its folders. */
export function wireOf(
  model: AppModel,
  readiness: AppReadiness = "ready",
): AppSnapshotWire {
  return snapshotWire(
    model.snapshot(),
    readiness,
    () => undefined,
    () => undefined,
    () => false,
  );
}

/**
 * The Sidebar's order, git having answered about none of the folders: the
 * projection's own function, so a test lands where the app would.
 */
export const drawnWithoutGit: DrawnOrder = (snapshot) =>
  drawnWorkspaceOrder(
    snapshot,
    () => undefined,
    () => false,
  );

export function drawn(model: AppModel): readonly WorkspaceId[] {
  return drawnWithoutGit(model.snapshot());
}

/** What it makes has a random id, unless `mint` gives a known one. */
export function coordinatorFor(
  model: AppModel,
  mint: Partial<Mint> = {},
): AppCoordinator {
  return new AppCoordinator(model, drawnWithoutGit, {
    workspaceId: () => aWorkspaceId(randomUUID()),
    agentId: () => anAgentId(randomUUID()),
    confirmationId: () => aConfirmationId(randomUUID()),
    ...mint,
  });
}
