/**
 * What a Sidebar row reads and does that is not about that row: one value,
 * given by the column (`Sidebar.tsx`), and what selecting a row means.
 */

import type { AgentId, WorkspaceId } from "../../../model/ids";
import type { Point } from "../../../model/geometry";
import { createContext, useCallback, useContext } from "react";
import type {
  AgentProfilesWire,
  AgentWire,
  AppIntentWire,
  WorkspaceWire,
} from "../../../ipc/appShell";
import { useSidebar, type SidebarValue } from "../../sidebar/SidebarContext";
import { shellBridge } from "../../window/bridge";
import type { Reorder } from "./useReorder";

/**
 * What a row reads of the column besides its props: what is the same for
 * every row.
 *
 * Narrowed from `useSidebar()` by the column, so that what a row does not
 * read cannot redraw it. The whole value carries the usage limits, the
 * repository status and the appearance as well, and a row that read it was
 * drawn again, every row of the list, each time one of those moved.
 * Whether the keys are in the Sidebar is not here either: only the row that
 * holds the selection draws it, so it is that row's prop (`RowSelection`).
 */
export interface RowContextValue {
  readonly selectRow: SelectRow;
  readonly dispatch: (intent: AppIntentWire) => void;
  readonly openLink: (url: string, workspaceId: WorkspaceId) => void;
  /** Get rid of a Workspace, whatever kind it is (`closeWorkspace`). */
  readonly closeWorkspace: (workspaceId: WorkspaceId) => void;
  /** A right-click on an Agent's row. */
  readonly openAgentMenu: (agent: AgentWire, at: Point) => void;
  /**
   * A right-click on a Workspace's row: its group, its container, its links
   * and its close. Scratch has nothing to offer and no menu.
   */
  readonly openWorkspaceMenu: (
    workspace: WorkspaceWire,
    at: Point,
    menu: { readonly deletesWorktree: boolean },
  ) => void;
  readonly reportFailure: (error: unknown) => void;
  /** The Orchestrator board (a Sidebar with no board: the empty one). */
  readonly board: SidebarValue["board"];
  /** The rail: the rows' words taken off. */
  readonly collapsed: boolean;
  /** The Orchestrator's own agent, drawn on its own row and no other. */
  readonly orchestratorAgentId: AgentId | undefined;
  /** The profiles an Agent can be started with, and whether they are there. */
  readonly agentProfiles: AgentProfilesWire;
  /** What the rows need while something is being dragged. */
  readonly reorder: Reorder;
}

export const RowContext = createContext<RowContextValue | null>(null);

export function useRowContext(): RowContextValue {
  const value = useContext(RowContext);
  if (!value) throw new Error("a Sidebar row is drawn outside its column");
  return value;
}

/**
 * Selecting a row, and where the keyboard goes once it is selected.
 *
 * The selection is the same intent whoever raised it. What differs is what was
 * *meant* by it, and there are only two meanings:
 *
 * **A pointer selection means "take me there."** Somebody clicked a row —
 * expanded or on the rail — and what they want next is the thing they clicked:
 * the editor with its last-typed-into view, or the Agent's terminal. Leaving
 * the keys in a column they reached with the mouse means the next thing they
 * type goes to the arrow-key walk.
 *
 * **A keyboard selection means "and stay here."** Somebody is standing in the
 * Sidebar after `focus_sidebar` (from the command line) and walking it
 * with the arrows; Return there chooses a row without leaving the list, and
 * the next ↓ has to still be a ↓. Escape is the way out, and it is the same
 * request this makes.
 *
 * Which one it was is on the event and nowhere else: a click raised by a
 * pointer carries a `detail` of at least one, and a click raised by activating
 * a focused button from the keyboard carries zero. So this is read off the
 * activation rather than kept as a flag some other handler has to set and some
 * other handler has to clear — there is no second path to the same selection,
 * and nothing to time out.
 *
 * Where the keyboard actually lands is not decided here: it is main's
 * (`ShellWindow`, placed in the document by `window/keyboard.ts`).
 * `focusSurface` is a request to main, which clears the one fact that says
 * "the person asked for the Sidebar" and then asks `keyboardChild` again — the
 * same door Escape uses, so the two can never come to disagree. It is sent
 * *after* the selection has been applied, because the child the keys belong to
 * is a function of the selection: asked any earlier it would answer with the
 * row that was selected a moment ago.
 *
 * **A click is a destination.** The same `detail` says whether the row is a
 * place for Back and Forward: a click on it is going there on purpose, so the
 * selection carries `reason: "explicit"` and is recorded at once, where
 * walking the list from the keyboard is passing over rows and records only
 * what is then used (`NavigationReason`, `docs/window-and-pages.md`).
 */
type SelectRow = (
  event: { readonly detail: number },
  intent: AppIntentWire,
) => void;

export function useSelectRow(): SelectRow {
  const { dispatch } = useSidebar();
  return useCallback(
    (event: { readonly detail: number }, intent: AppIntentWire) => {
      const byPointer = event.detail > 0;
      const chosen: AppIntentWire =
        byPointer && intent.type === "select_context"
          ? { ...intent, reason: "explicit" }
          : intent;
      void dispatch(chosen).then(() => {
        if (byPointer) void shellBridge().focusSurface();
      });
    },
    [dispatch],
  );
}
