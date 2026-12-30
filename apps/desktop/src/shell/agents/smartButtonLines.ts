import type { WorkspaceRepository } from "../../model/workspaceRepository";
import type { AgentActionWire } from "../../ipc/agentActions";
import type { AgentWire } from "../../ipc/appShell";
import { ACTION_TRIGGERS, smartButtonTriggers } from "../../model/agentActions";
import { isAutomaticTrigger } from "../../model/automaticActions";
import { useLayoutEffect, useRef } from "react";
import { useLingering } from "../motion";

export interface SmartButtonLine {
  readonly action: AgentActionWire;
  /** Its condition holds now; false only for a ticked automatic action. */
  readonly active: boolean;
}

/**
 * The offered actions, plus every action ticked as automatic whose condition
 * does not hold now: drawn but not pressable, as it fires on its own when the
 * condition arises.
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
 * The lines to mount, each that just left still among them while its exit plays
 * (`useLingering`).
 */
export function usePresence(
  lines: readonly SmartButtonLine[],
): readonly LinePresence[] {
  // Lines there from the first render were not coming, so they play no enter.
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
