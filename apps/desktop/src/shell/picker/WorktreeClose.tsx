/**
 * Closing a worktree that has something in it to lose.
 *
 * A worktree is a folder git made so that work could happen somewhere, so
 * closing the workspace deletes it — otherwise a machine fills up with
 * checkouts nobody can account for. That is only safe when there is nothing in
 * the folder to lose, which is why a *clean* worktree never reaches this sheet:
 * `closeWorkspaceOrWorktree` removes it without asking. Which rows are
 * worktrees at all is `closingDeletesWorktree`, read by main to decide this and
 * by the sidebar so its button can say what it is about to do.
 *
 * **Two answers and a cancel, because there really are three things a
 * person means**: keep the folder and just take the Workspace off the
 * sidebar, delete it anyway, uncommitted work included, or do nothing.
 *
 * The title asks, naming the Workspace; the body says the one consequence
 * (what deleting loses, and where); the answers are verbs, and none of them
 * repeats the name. Deleting destroys, so Return is Cancel (`Dialog`).
 */

import { Dialog } from "../components/shell/Dialog";
import { closeHeading } from "../../model/closing";
import { usePicker } from "./PickerContext";

export interface WorktreeCloseProps {
  readonly workspaceId: string;
  readonly label: string;
  readonly root: string;
  readonly branch?: string;
  /** Nothing when DevHub could not read the working tree at all. */
  readonly dirty?: boolean;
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
        dirty === true
          ? `未コミットの変更があるワークツリーです。削除すると、${root} と${branch ? ` ${branch} の` : "その中の"}未コミットの変更がすべて消えます。`
          : // Not knowing is not clean, and saying which of the two it is
            // matters: "there are changes" and "DevHub could not tell" lead to
            // different decisions.
            `ワークツリーですが、未コミットの変更があるかどうか確認できませんでした。削除すると、${root} とその中の変更がすべて消えます。`
      }
      answers={{
        alternative: { id: "close", label: "閉じるだけ" },
        destructive: { id: "delete", label: "削除して閉じる" },
      }}
      onChoose={(id) => {
        // The sheet reports *which answer*, and nothing else. It used to pick
        // between a raw `request_close_workspace` and `removeWorktree(id,
        // force)` — one question carried out down two paths, with the renderer
        // deciding `--force` and the "just close" path going around main's
        // close rule entirely. Cancel is this sheet dismissing itself, so it
        // is `onCancel`, and the one answer nothing is sent for.
        if (id === "close" || id === "delete") {
          void answerWorktreeClose(workspaceId, id);
        }
        onDismiss();
      }}
      onCancel={onDismiss}
    />
  );
}
