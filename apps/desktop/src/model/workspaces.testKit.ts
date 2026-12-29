/**
 * Workspaces for tests that need a model, which is always made with its
 * Scratch: today's daily folder, an ordinary Workspace.
 */

import { drawnWorkspaceOrder } from "./drawnOrder.js";
import { randomUUID } from "node:crypto";
import type { AppSnapshotWire } from "../ipc/appShell.js";
import { AppModel } from "./appModel.js";
import { AppCoordinator, type DrawnOrder, type Mint } from "./coordinator.js";
import { agentId, workspaceId, type WorkspaceId } from "./ids.js";
import { Workspace } from "./workspace.js";
import { workspaceLocation } from "./location.js";
import { confirmationId, type AppReadiness } from "./intents.js";
import { snapshotWire } from "../main/shell/snapshotWire.js";

/** Where the tests' Scratch lives. Not a real folder; nothing touches it. */
export const SCRATCH_PATH = "/scratch-test/junk/20260923";

export function localWorkspace(
  path: string,
  id: string = randomUUID(),
): Workspace {
  const workspace = new Workspace(
    workspaceId(id),
    workspaceLocation({ kind: "local", path }),
  );
  // The person's, as a Workspace they opened with prefix f: listed.
  workspace.setPinned(true);
  return workspace;
}

export function scratchWorkspace(path: string = SCRATCH_PATH): Workspace {
  return localWorkspace(path);
}

/** A model whose only Workspace is its Scratch. */
export function scratchModel(path: string = SCRATCH_PATH): AppModel {
  return new AppModel(scratchWorkspace(path));
}

/**
 * A model as the pages are sent it, DevHub ready, git having answered about none of its
 * folders.
 */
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
 * The Sidebar's order for a model none of whose folders git has answered
 * about: the person's arrangement over the names. The projection's own
 * function, so a test lands where the app would.
 */
export const drawnWithoutGit: DrawnOrder = (snapshot) =>
  drawnWorkspaceOrder(
    snapshot,
    () => undefined,
    () => false,
  );

/** `drawnWithoutGit`, read off a model directly. */
export function drawn(model: AppModel): readonly WorkspaceId[] {
  return drawnWithoutGit(model.snapshot());
}

/**
 * A coordinator over `model` that reads the Sidebar's order as the app does.
 * What it makes has a random id, unless `mint` gives a known one.
 */
export function coordinatorFor(
  model: AppModel,
  mint: Partial<Mint> = {},
): AppCoordinator {
  return new AppCoordinator(model, drawnWithoutGit, {
    workspaceId: () => workspaceId(randomUUID()),
    agentId: () => agentId(randomUUID()),
    confirmationId: () => confirmationId(randomUUID()),
    ...mint,
  });
}
