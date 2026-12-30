import { madeByPointer } from "../../window/pointerDrag";
import type { AgentId } from "../../../model/ids";
import type { Point } from "../../../model/geometry";
import { createContext, useCallback, useContext } from "react";
import type {
  PageIntent,
  AgentWire,
  WorkspaceWire,
} from "../../../ipc/appShell";
import { useSidebar, type SidebarValue } from "../../sidebar/SidebarContext";
import { shellBridge } from "../../window/bridge";
import type { Reorder } from "./useReorder";

/**
 * What a row reads of the column besides its props: what is the same for every
 * row. Narrowed from `useSidebar()`, because every row that read the usage
 * limits or the repository status would be drawn again each time one of those
 * moved. Whether the keys are in the Sidebar is the one row's that draws it
 * (`RowSelection`).
 */
export interface RowContextValue
  extends Pick<
    SidebarValue,
    "agentProfiles" | "board" | "closeWorkspace" | "openLink" | "reportFailure"
  > {
  readonly selectRow: SelectRow;
  readonly dispatch: (intent: PageIntent) => void;
  readonly openAgentMenu: (agent: AgentWire, at: Point) => void;
  /** Scratch has nothing to offer and no menu. */
  readonly openWorkspaceMenu: (
    workspace: WorkspaceWire,
    at: Point,
    menu: { readonly deletesWorktree: boolean },
  ) => void;
  /** The rail. */
  readonly collapsed: boolean;
  readonly orchestratorAgentId: AgentId | undefined;
  readonly reorder: Reorder;
}

export const RowContext = createContext<RowContextValue | null>(null);

export function useRowContext(): RowContextValue {
  const value = useContext(RowContext);
  if (!value) throw new Error("a Sidebar row is drawn outside its column");
  return value;
}

/**
 * Selecting a row, and where the keyboard goes once it is selected
 * (`docs/window-and-pages.md`, "The keyboard"). A pointer's selection is also a
 * place for Back and Forward at once; the keyboard's is passing over rows.
 */
type SelectRow = (
  event: { readonly detail: number },
  intent: PageIntent,
) => void;

export function useSelectRow(): SelectRow {
  const { dispatch } = useSidebar();
  return useCallback(
    (event: { readonly detail: number }, intent: PageIntent) => {
      const byPointer = madeByPointer(event);
      const chosen: PageIntent =
        byPointer && intent.kind === "select_context"
          ? { ...intent, reason: "explicit" }
          : intent;
      void dispatch(chosen).then(() => {
        if (byPointer) void shellBridge().focusSurface();
      });
    },
    [dispatch],
  );
}
