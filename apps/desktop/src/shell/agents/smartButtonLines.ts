/**
 * Which Smart Buttons there are: the actions on offer, those that fire by
 * themselves, and those on their way out.
 */

import type { WorkspaceRepository } from "../../model/workspaceRepository";
import type { AgentActionWire } from "../../ipc/agentActions";
import type { AgentWire } from "../../ipc/appShell";
import { ACTION_TRIGGERS, smartButtonTriggers } from "../../model/agentActions";
import { isAutomaticTrigger } from "../../model/automaticActions";
import { useLayoutEffect, useRef } from "react";
import { useLingering } from "../motion";

/** One line of the stack: an action, and whether pressing it is on offer. */
export interface SmartButtonLine {
  readonly action: AgentActionWire;
  /** Its condition holds now; false only for a ticked automatic action. */
  readonly active: boolean;
}

/**
 * The lines to draw: the offered actions, plus every action ticked as
 * automatic whose condition does not hold now (drawn but not pressable —
 * it fires on its own when the condition arises). One order throughout:
 * trigger order, then each trigger's own.
 */
export function smartButtonLines(
  agent: Pick<AgentWire, "drawn" | "automaticActions">,
  repository: WorkspaceRepository | undefined,
  actions: readonly AgentActionWire[],
): readonly SmartButtonLine[] {
  const holding = smartButtonTriggers(agent.drawn.status, repository);
  const ticked = agent.automaticActions ?? [];
  return ACTION_TRIGGERS.flatMap((trigger) =>
    actions
      .filter((action) => action.trigger === trigger && action.button)
      .flatMap((action): SmartButtonLine[] => {
        if (holding.includes(trigger)) return [{ action, active: true }];
        return isAutomaticTrigger(trigger) && ticked.includes(action.id)
          ? [{ action, active: false }]
          : [];
      }),
  );
}

interface LinePresence {
  readonly line: SmartButtonLine;
  readonly exiting: boolean;
  /** Appeared while the panel was showing: plays its enter animation. */
  readonly entering: boolean;
}

const lineId = (line: SmartButtonLine) => line.action.id;

/**
 * The lines to mount: the current ones, and each that just left, in the
 * place it had, for as long as its exit plays (`useLingering`).
 */
export function usePresence(
  lines: readonly SmartButtonLine[],
): readonly LinePresence[] {
  // Lines there from the first render: they were not "coming", so no enter.
  const initial = useRef<Set<string>>(new Set(lines.map(lineId)));
  const drawn = useLingering(lines, lineId);
  useLayoutEffect(() => {
    const now = new Set(lines.map(lineId));
    for (const id of [...initial.current])
      if (!now.has(id)) initial.current.delete(id);
  }, [lines]);
  return drawn.map(({ item, leaving }) => ({
    line: item,
    exiting: leaving,
    entering: !leaving && !initial.current.has(lineId(item)),
  }));
}
