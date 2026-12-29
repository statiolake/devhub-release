/**
 * A task's own menu, wherever the task is drawn: on its node, in its head.
 */

import type { TaskWire } from "../../ipc/orchestratorBoard";
import { shellBridge } from "../window/bridge";
import { commandTitle, type CommandId } from "../../model/commands";
import {
  menuHandlers,
  openLinkMenu,
  type MenuHandlers,
} from "../conversation/linkMenu";

/**
 * A task's right-click (its node, its head in the details and on its
 * page), and Shift+F10 or the menu key on its node: 「タスクを削除…」 and,
 * when it has a worktree (main reads which, `orchestratorTaskWorktrees`),
 * 「タスクとワークツリーを削除…」. Each item is the command of that name
 * (`delete_task`, `delete_task_and_worktree`): main asks first, on the
 * desktop, then deletes (`main/orchestrator/taskDeletion.ts`).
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
