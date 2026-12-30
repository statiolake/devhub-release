import type { TaskWire } from "../../ipc/orchestratorBoard";
import { shellBridge } from "../window/bridge";
import { commandTitle, type CommandId } from "../../model/commands";
import {
  menuHandlers,
  openLinkMenu,
  type MenuHandlers,
} from "../conversation/linkMenu";

/**
 * A task's own menu, wherever the task is drawn (`docs/orchestrator.md`,
 * "Deleting a task").
 */
export function taskMenuHandlers(
  task: TaskWire,
  reportFailure: (error: unknown) => void,
): MenuHandlers {
  return menuHandlers((at) => {
    const bridge = shellBridge();
    const item = (id: CommandId, worktree: boolean) => ({
      id,
      label: commandTitle(id),
      run: () => bridge.deleteOrchestratorTask(task.id, worktree),
    });
    void bridge
      .orchestratorTaskWorktrees(task.id)
      .then((worktrees) => {
        openLinkMenu(
          [
            item("delete_task", false),
            ...(worktrees.length === 0
              ? []
              : [item("delete_task_and_worktree", true)]),
          ],
          at,
          {
            showContextMenu: (request) => bridge.showContextMenu(request),
            reportFailure,
          },
        );
      })
      .catch(reportFailure);
  });
}
