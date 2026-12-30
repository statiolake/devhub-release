import type { WorkspaceId } from "../../model/ids";
import type { PageIntent, AppOutcomeWire } from "../../ipc/appShell";
import { shellBridge } from "../window/bridge";
import { documentModel } from "./documentModel";

export interface WindowCalls {
  readonly dispatch: (
    intent: PageIntent,
  ) => Promise<AppOutcomeWire | undefined>;
  readonly closeWorkspace: (workspaceId: WorkspaceId) => void;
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
