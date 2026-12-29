/** The calls every region of the window makes of main, its failures raised (`DocumentModel.raise`). */

import type { WorkspaceId } from "../../model/ids";
import type { AppIntentWire, AppOutcomeWire } from "../../ipc/appShell";
import { shellBridge } from "../window/bridge";
import { documentModel } from "./documentModel";

export interface WindowCalls {
  /** No region draws a modal: a confirmation goes to main, which puts it on the modal layer (the Model's default). */
  readonly dispatch: (
    intent: AppIntentWire,
  ) => Promise<AppOutcomeWire | undefined>;
  /** Get rid of a workspace, whatever kind. **The one path**; see the bridge. */
  readonly closeWorkspace: (workspaceId: WorkspaceId) => void;
  /** Hand a failure to main. What arrived is never raised again. */
  readonly reportFailure: (error: unknown) => void;
}

export function windowCalls(): WindowCalls {
  const bridge = shellBridge();
  const model = documentModel(bridge);
  return {
    dispatch: (intent) => model.dispatch(intent),
    closeWorkspace: (workspaceId) => {
      void bridge.closeWorkspace(workspaceId).catch(model.raise);
    },
    reportFailure: model.raise,
  };
}
