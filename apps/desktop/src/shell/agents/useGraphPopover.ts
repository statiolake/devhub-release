import { nodeKey, type NodeKey, type NodeRef } from "../../model/plan";
import { useCallback, useState } from "react";
import type { OrchestratorViewStateWire } from "../../ipc/appShell";
import { popoverView, popoverOf } from "../../model/orchestratorView";
import type { AgentsValue } from "./AgentsContext";

/**
 * Where the popover has been in this opening, and the node (`at`) that is the
 * way back from.
 */
interface Trail {
  readonly at: NodeRef | undefined;
  readonly steps: readonly NodeRef[];
}

/**
 * The one popover over the diagram, and what moves it. Which node's it is is
 * the model's (`placeView`); kept here is only its way back within one opening.
 */
export interface GraphPop {
  readonly pop: NodeKey | undefined;
  /** The node it was moved from. */
  readonly backTo: NodeKey | undefined;
  /**
   * `follow`: by a link in the one that is open, which keeps where it came
   * from.
   */
  readonly openPop: (ref: NodeRef, follow?: boolean) => void;
  /**
   * By Esc, a click outside or the node again: written into the entry on
   * screen, never a step of the history (`AppModel.leaveOrchestratorView`).
   */
  readonly closePop: () => void;
  readonly backPop: () => void;
  readonly closePopAnswered: () => void;
}

const keyOf = (ref: NodeRef | undefined): NodeKey | undefined =>
  ref && nodeKey(ref);

export function useGraphPopover(
  told: OrchestratorViewStateWire | undefined,
  dispatch: AgentsValue["dispatch"],
): GraphPop {
  const [kept, setTrail] = useState<Trail>(() => ({
    at: popoverOf(told?.view),
    steps: [],
  }));
  // Under a task's page the diagram stays as it was left.
  const at = told?.view.kind === "graph" ? told.view.popover : kept.at;
  const pop = keyOf(at);
  let trail = kept;
  if (pop !== keyOf(kept.at)) {
    // Moved by another than the pane: a `devhub:` link in the open one leaves
    // the node it was on behind; Back, Forward and a closing start over.
    trail = {
      at,
      steps:
        told?.arrived === "open" && kept.at !== undefined && at !== undefined
          ? [...kept.steps, kept.at]
          : [],
    };
    setTrail(trail);
  }
  const { at: now, steps } = trail;
  const show = useCallback(
    (ref: NodeRef, back: readonly NodeRef[]) => {
      setTrail({ at: ref, steps: back });
      void dispatch({
        kind: "show_orchestrator_view",
        view: popoverView(ref),
        reason: "explicit",
      }).catch(() => undefined);
    },
    [dispatch],
  );
  const openPop = useCallback(
    (ref: NodeRef, follow = false) => {
      show(
        ref,
        follow && now !== undefined && keyOf(now) !== keyOf(ref)
          ? [...steps, now]
          : [],
      );
    },
    [show, now, steps],
  );
  const closePop = useCallback(() => {
    void dispatch({ kind: "leave_orchestrator_view" }).catch(() => undefined);
  }, [dispatch]);
  const backTo = steps[steps.length - 1];
  const backPop = useCallback(() => {
    if (backTo !== undefined) show(backTo, steps.slice(0, -1));
  }, [show, backTo, steps]);
  const closePopAnswered = useCallback(() => {
    void dispatch({
      kind: "show_orchestrator_view",
      view: popoverView(undefined),
    }).catch(() => undefined);
  }, [dispatch]);
  return {
    pop,
    backTo: keyOf(backTo),
    openPop,
    closePop,
    backPop,
    closePopAnswered,
  };
}
