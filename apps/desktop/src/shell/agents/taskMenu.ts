/**
 * A task's own menu, wherever the task is drawn: on its node, in its head.
 */

import type { TaskWire } from "../../ipc/orchestratorBoard";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import { shellBridge } from "../window/bridge";
import { commandTitle, type CommandId } from "../../model/commands";
import { isMenuKey, openLinkMenu } from "../conversation/linkMenu";

/**
 * A task's right-click (its node, its head in the details and on its
 * page), and Shift+F10 or the menu key on its node: 「タスクを削除…」 and,
 * when it has a worktree (main reads which, `orchestratorTaskWorktrees`),
 * 「タスクとワークツリーを削除…」. Each item is the command of that name
 * (`delete_task`, `delete_task_and_worktree`): main asks first, on the
 * desktop, then deletes (`main/shell/taskDeletion.ts`). None on a done task.
 */
export function taskMenuHandlers(
  task: TaskWire,
  reportFailure: (error: unknown) => void,
): {
  readonly onContextMenu?: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void;
} {
  if (task.done !== undefined) return {};
  const open = (at: { readonly x: number; readonly y: number }) => {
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
          (request) => bridge.showContextMenu(request),
          reportFailure,
        );
      })
      .catch(reportFailure);
  };
  return {
    onContextMenu: (event) => {
      // Text selected in it is copied the ordinary way.
      const selection = window.getSelection();
      if (
        selection !== null &&
        !selection.isCollapsed &&
        selection.anchorNode !== null &&
        event.currentTarget.contains(selection.anchorNode)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const keyboard = event.clientX === 0 && event.clientY === 0;
      const box = event.currentTarget.getBoundingClientRect();
      open(
        keyboard
          ? { x: box.left, y: box.bottom }
          : { x: event.clientX, y: event.clientY },
      );
    },
    onKeyDown: (event) => {
      if (!isMenuKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const box = event.currentTarget.getBoundingClientRect();
      open({ x: box.left, y: box.bottom });
    },
  };
}
