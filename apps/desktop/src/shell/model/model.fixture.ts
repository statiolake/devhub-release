/**
 * A test's document Model: the parts a view reads, given outright
 * (`DocumentModel.seed`), on a bridge of their own when the test has none.
 */

import type { AgentId } from "../../model/ids";
import { act } from "@testing-library/react";
import type { AppSnapshotWire } from "../../ipc/appShell";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
} from "../../ipc/orchestratorBoard";
import { documentModel, type Model } from "./documentModel";

export function seedModel(parts: Partial<Model>): void {
  window.devhub ??= {};
  documentModel().seed(parts);
}

/**
 * The snapshot seeded, and every Agent in it: what a test's Agent pane
 * holds (`AgentPane`'s `holds`). The pane reads the appearance too (a TUI
 * Agent's terminal), seeded as main gives it before it has answered, and the
 * board (what the main leader's conversation shows besides its Agents).
 */
export function holdingAll(
  snapshot: AppSnapshotWire,
  board: OrchestratorBoardWire = EMPTY_BOARD,
): readonly AgentId[] {
  seedModel({ snapshot, appearance: undefined, board });
  return snapshot.workspaces.flatMap((workspace) =>
    workspace.agents.map((agent) => agent.id),
  );
}

/**
 * What main pushed is committed: the Model applies what arrives once per
 * frame, so the frame after the push has it, and React has drawn it.
 */
export async function modelCommitted(): Promise<void> {
  await act(
    () =>
      new Promise<void>((resolve) => {
        // Asked after the Model's own frame, so it runs after it.
        requestAnimationFrame(() => {
          resolve();
        });
      }),
  );
}
