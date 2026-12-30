import type { AgentId, WorkspaceId } from "../../model/ids";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import type { PageIntent, PromptCacheWire } from "../../ipc/appShell";
import { shellBridge } from "../window/bridge";
import { windowCalls, type WindowCalls } from "../model/windowCalls";
import {
  partsOf,
  useModel,
  type Model,
  type DocumentPart,
} from "../model/documentModel";

/** Besides the snapshot, which its page hands it (`SidebarApp.tsx`). */
const PARTS = [
  "appearance",
  "agentProfiles",
  "repositoryStatus",
  "usageLimits",
  "board",
] as const satisfies readonly DocumentPart[];

const columnParts = (model: Model) => partsOf(model, PARTS);

export interface SidebarValue
  extends Pick<Model, (typeof PARTS)[number]>,
    WindowCalls {
  /** In that Workspace's browser. */
  readonly openLink: (url: string, workspaceId: WorkspaceId) => void;
  readonly openCliInTerminal: (agentId: AgentId) => void;
  readonly attachContainer: (workspaceId: WorkspaceId) => void;
}

/** Its row is drawn again as it moves; undefined: the Agent has none. */
export function usePromptCache(agentId: AgentId): PromptCacheWire | undefined {
  return useModel(["promptCaches"], (model) => model.promptCaches[agentId]);
}

export const SidebarContext = createContext<SidebarValue | null>(null);

export function useSidebar(): SidebarValue {
  const value = useContext(SidebarContext);
  if (!value) {
    throw new Error("useSidebar must be used inside SidebarProvider");
  }
  return value;
}

/**
 * For a control that does not wait for the answer: `DocumentModel.dispatch` has
 * it. Never the raw bridge, which would drop the question that closing a busy
 * Agent is answered with.
 */
export function useSidebarDispatch(): (intent: PageIntent) => void {
  const { dispatch } = useSidebar();
  return useCallback(
    (intent: PageIntent) => {
      void dispatch(intent);
    },
    [dispatch],
  );
}

export function SidebarProvider({ children }: { children: ReactNode }) {
  const parts = useModel(PARTS, columnParts);

  const calls = useMemo(() => {
    const bridge = shellBridge();
    const calls = windowCalls();
    return {
      ...calls,
      openLink: (url: string, workspaceId: WorkspaceId) => {
        void bridge.openLink(url, { workspaceId }).catch(calls.reportFailure);
      },
      openCliInTerminal: (agentId: AgentId) => {
        void bridge.openCliInTerminal(agentId).catch(calls.reportFailure);
      },
      attachContainer: (workspaceId: WorkspaceId) => {
        void bridge.attachContainer(workspaceId).catch(calls.reportFailure);
      },
    };
  }, []);

  const value = useMemo<SidebarValue>(
    () => ({ ...calls, ...parts }),
    [calls, parts],
  );

  return (
    <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>
  );
}
