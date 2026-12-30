/**
 * The question before a worktree that holds something, or may, is closed
 * (`closeWorkspaceOrWorktree`, `main/shell/closeQuestions.ts`, has when it is
 * asked).
 *
 * **Two answers and a cancel, because there really are three things a person
 * means**: keep the folder and just take the Workspace off the sidebar, delete
 * it anyway, uncommitted work included, or do nothing.
 */

import { Dialog } from "../components/shell/Dialog";
import { UNCOMMITTED } from "../../model/workAtRisk";
import { closeHeading } from "../../model/closing";
import { usePicker } from "./PickerContext";
import type { ModalShows } from "../../ipc/modals";

export interface WorktreeCloseProps extends ModalShows<"worktree-close"> {
  readonly onDismiss: () => void;
}

export function WorktreeClose({
  workspaceId,
  label,
  root,
  branch,
  dirty,
  onDismiss,
}: WorktreeCloseProps) {
  const { answerWorktreeClose } = usePicker();

  return (
    <Dialog
      title={closeHeading(label)}
      question={
        // Not knowing is not clean, and saying which of the two it is
        // matters: "there are changes" and "DevHub could not tell" lead to
        // different decisions.
        `${
          dirty === true
            ? `${UNCOMMITTED}があるワークツリーです`
            : `ワークツリーですが、${UNCOMMITTED}があるかどうか確認できませんでした`
        }。削除すると、${root} と${branch ? ` ${branch} の` : "その中の"}${UNCOMMITTED}がすべて消えます。`
      }
      answers={{
        alternative: { id: "close", label: "閉じるだけ" },
        destructive: { id: "delete", label: "削除して閉じる" },
      }}
      onChoose={(id) => {
        if (id === "close" || id === "delete") {
          void answerWorktreeClose(workspaceId, id);
        }
        onDismiss();
      }}
      onCancel={onDismiss}
    />
  );
}
