/**
 * What the Sidebar holds, and the whole of it.
 *
 * The projection it lists, the appearance it draws at, the agent profiles its
 * `+` offers, the repository status its rows letter, and the four calls a row
 * makes. Nothing else — no notices, no modal set, no workspace picker
 * candidates, no window title. Its bridge cannot spell those either; see
 * `SidebarBridge` in `ipc/contract.ts` and `preload/shell.ts`.
 *
 * A failure is not told here either: the Sidebar raises what began here and
 * draws none of it.
 */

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

/** The parts of the Model it holds besides the snapshot, which its page hands it (`SidebarApp.tsx`). */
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
  /** A destination a row named, in that row's Workspace's browser. */
  readonly openLink: (url: string, workspaceId: WorkspaceId) => void;
  /** The Agent's own CLI on its conversation, typed into a terminal. */
  readonly openCliInTerminal: (agentId: AgentId) => void;
  /** Row menu's Attach Container…: main asks which, on the machine. */
  readonly attachContainer: (workspaceId: WorkspaceId) => void;
}

/** The Agent's prompt cache, if it has one: its row is drawn again as it moves. */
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
 * The column's one way to raise an intent.
 *
 * Every control in the Sidebar raises intents and none of them waits for the
 * answer — the answer is the page's, not the button's: the model client
 * applies the snapshot, puts a `confirmation_required` on the modal layer and
 * hands a failure to main. So this is the whole of what a control needs, and
 * it is a hook rather than a prop threaded down from the page.
 *
 * It is the only path: one beside it that did not read the outcome would throw
 * away the confirmation that closing a busy Agent is answered with.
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

  // The calls, the same for the column's life.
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
