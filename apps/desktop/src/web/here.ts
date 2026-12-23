/**
 * Where the phone is: its address, which is its own and never the window's
 * selection (`docs/web-ui.md`). Said to the document's Model as where the page
 * is (`Here`), which every view reads beside DevHub's snapshot.
 */

import type { ContextWire } from "../ipc/appShell";
import { landedIn, selectedWorkspace } from "../model/sidebarOrder";
import { popoverView } from "../model/orchestratorView";
import type { DocumentModel } from "../shell/model/documentModel";
import type { Route, Router } from "./router";

/** What a route shows; undefined: the list, which selects nothing itself. */
function contextAt(route: Route): ContextWire | undefined {
  switch (route.kind) {
    case "agent":
      return { kind: "agent", agentId: route.agentId };
    case "orchestrator":
    case "task":
      return { kind: "orchestrator" };
    case "agents":
    case "unknown":
      return undefined;
  }
}

/**
 * Say where the phone is, now, each time its address moves, and when the row
 * the list keeps has gone.
 */
export function followAddress(
  router: Router,
  model: Pick<DocumentModel, "preview" | "get" | "subscribe">,
): void {
  // The list keeps the row of the Agent last opened, and once that is gone
  // the one closing it lands on, as the window does.
  let kept: ContextWire | undefined;
  let before = model.get().snapshot;
  const say = (): void => {
    const route = router.current();
    const context = contextAt(route) ?? kept;
    model.preview({
      here: {
        ...(context === undefined ? {} : { context }),
        view: {
          view:
            route.kind === "task"
              ? { kind: "task", id: route.id }
              : popoverView(
                  route.kind === "orchestrator" ? route.popover : undefined,
                ),
          arrived: "open",
        },
      },
    });
  };
  const opened = (): void => {
    const context = contextAt(router.current());
    if (context?.kind === "agent") kept = context;
    say();
  };
  opened();
  router.subscribe(() => {
    opened();
  });
  model.subscribe(["snapshot"], () => {
    const now = model.get().snapshot;
    const was = before;
    before = now;
    if (kept === undefined || was === undefined || now === undefined) return;
    const stood = (row: ContextWire): boolean =>
      selectedWorkspace(was, row) !== undefined;
    const stands = (row: ContextWire): boolean =>
      selectedWorkspace(now, row) !== undefined;
    // One that has not come yet is not one that went.
    if (stands(kept) || !stood(kept)) return;
    kept = landedIn(kept, was.workspaces, stands, now);
    say();
  });
}
