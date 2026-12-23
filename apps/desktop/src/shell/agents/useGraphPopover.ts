/**
 * The popover open over the diagram, and where it was moved from.
 *
 * Which node's it is is the state of the entry on screen, not a place in Back
 * and Forward (`placeView`): the model's (`usePaneView`), which writes it
 * into the entry. Back closes one that is open, and Back and Forward to an
 * entry bring back the one it was left with. Kept here is only its way back
 * within one opening (`trail`).
 */

import { useCallback, useState } from "react";
import type { OrchestratorViewStateWire } from "../../ipc/appShell";
import { popoverView } from "../../model/orchestratorView";
import type { AgentsValue } from "./AgentsContext";

/** Where the popover has been in this opening, and the node (`at`) that is the way back from. */
interface Trail {
  readonly at: string | undefined;
  readonly steps: readonly string[];
}

export function useGraphPopover(
  told: OrchestratorViewStateWire | undefined,
  dispatch: AgentsValue["dispatch"],
): {
  /** The node whose popover is open. */
  readonly pop: string | undefined;
  /** The node it was moved from, for its Back. */
  readonly backTo: string | undefined;
  /** Opens a node's; `follow`: by a link in the one that is open. */
  readonly openPop: (ref: string, follow?: boolean) => void;
  readonly closePop: () => void;
  readonly backPop: () => void;
  readonly closePopAnswered: () => void;
} {
  const [kept, setTrail] = useState<Trail>(() => ({
    at: told?.view.kind === "graph" ? told.view.popover : undefined,
    steps: [],
  }));
  // Under a task's page the diagram stays as it was left.
  const pop = told?.view.kind === "graph" ? told.view.popover : kept.at;
  let trail = kept;
  if (pop !== kept.at) {
    // Moved by another than the pane: a `devhub:` link in the open one leaves
    // the node it was on behind; Back, Forward and a closing start over.
    trail = {
      at: pop,
      steps:
        told?.arrived === "open" && kept.at !== undefined && pop !== undefined
          ? [...kept.steps, kept.at]
          : [],
    };
    setTrail(trail);
  }
  const { steps } = trail;
  const show = useCallback(
    (ref: string, back: readonly string[]) => {
      setTrail({ at: ref, steps: back });
      void dispatch({
        type: "show_orchestrator_view",
        view: popoverView(ref),
        reason: "explicit",
      }).catch(() => undefined);
    },
    [dispatch],
  );
  // A node on the diagram starts over; a link inside the popover keeps
  // where it came from for Back.
  const openPop = useCallback(
    (ref: string, follow = false) => {
      show(
        ref,
        follow && pop !== undefined && pop !== ref ? [...steps, pop] : [],
      );
    },
    [show, pop, steps],
  );
  // Closed (Esc, a click outside, the node again): up to the diagram,
  // which the model writes into the entry on screen — never a step of the
  // history (`AppModel.leaveOrchestratorView`).
  const closePop = useCallback(() => {
    void dispatch({ type: "leave_orchestrator_view" }).catch(() => undefined);
  }, [dispatch]);
  // The popover's own Back: to the node it was moved from, written over.
  const backTo = steps[steps.length - 1];
  const backPop = useCallback(() => {
    if (backTo !== undefined) show(backTo, steps.slice(0, -1));
  }, [show, backTo, steps]);
  // An answer sent from a popover closes it, as Esc does.
  const closePopAnswered = useCallback(() => {
    void dispatch({
      type: "show_orchestrator_view",
      view: popoverView(undefined),
    }).catch(() => undefined);
  }, [dispatch]);
  return { pop, backTo, openPop, closePop, backPop, closePopAnswered };
}
