/**
 * The enabled extensions' entries on a task (`command.task`): which are
 * offered, their buttons and their keys.
 */

import { workspaceOfTask } from "../../ipc/taskPlaces";
import { characterKey } from "../typesText";
import {
  createContext,
  type ReactElement,
  type KeyboardEvent as ReactKeyboardEvent,
  useContext,
  useMemo,
} from "react";
import type { TaskWire } from "../../ipc/orchestratorBoard";
import {
  taskCommandContext,
  type TaskCommandOffer,
  taskCommandOffers,
  type ExtensionTaskEntries,
} from "../../model/taskCommands";
import { shellBridge } from "../window/bridge";
import { displayKeys, withKeys } from "../../model/keyNotation";
import { LinkWorkspaces } from "./taskPlaces";

export const NO_TASK_COMMANDS: readonly ExtensionTaskEntries[] = [];

export const TaskCommands = createContext<readonly ExtensionTaskEntries[]>([]);

/**
 * One whose `when` does not hold is not drawn (`model/taskCommands.ts`, main's
 * rule too).
 */
export function useTaskOffers(task: TaskWire): readonly TaskCommandOffer[] {
  const commands = useContext(TaskCommands);
  const workspaces = useContext(LinkWorkspaces);
  return useMemo(
    () =>
      commands.length === 0
        ? []
        : taskCommandOffers(
            commands,
            taskCommandContext(
              task,
              workspaceOfTask(task.agents, workspaces ?? []),
            ),
          ),
    [commands, task, workspaces],
  );
}

/** Main builds the context. */
function runTaskOffer(
  task: TaskWire,
  offer: TaskCommandOffer,
  reportFailure: (error: unknown) => void,
): void {
  void shellBridge()
    .runTaskCommand(task.id, offer.repository, offer.entry.id)
    .catch(reportFailure);
}

/** Whether the key was taken. */
export function takeTaskKey(
  event: ReactKeyboardEvent<HTMLElement>,
  task: TaskWire,
  offers: readonly TaskCommandOffer[],
  reportFailure: (error: unknown) => void,
): boolean {
  const key = characterKey(event, event.target);
  const offer = offers.find((one) => one.entry.key === key);
  if (key === undefined || offer === undefined) return false;
  event.preventDefault();
  event.stopPropagation();
  runTaskOffer(task, offer, reportFailure);
  return true;
}

/** For the row of its quick replies (`PopoverFoot`). */
export function taskEntryButtons(
  task: TaskWire,
  offers: readonly TaskCommandOffer[],
  reportFailure: (error: unknown) => void,
): readonly ReactElement[] {
  return offers.map((offer) => (
    <button
      key={`${offer.repository} ${offer.entry.id}`}
      type="button"
      className="mac-button orchestrator-option"
      data-size="small"
      data-task-entry={`${offer.repository}:${offer.entry.id}`}
      {...(offer.entry.key === undefined
        ? {}
        : {
            "aria-keyshortcuts": offer.entry.key,
            title: withKeys(offer.entry.title, displayKeys(offer.entry.key)),
          })}
      onClick={() => {
        runTaskOffer(task, offer, reportFailure);
      }}
    >
      {offer.entry.title}
    </button>
  ));
}
