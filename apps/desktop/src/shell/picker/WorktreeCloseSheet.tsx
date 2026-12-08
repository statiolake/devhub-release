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
 * **Three answers, because there really are three.** A two-button dialog would
 * have had to drop one of them, and each of the three is something a person
 * genuinely means:
 *
 *   - keep the folder and just take the workspace off the sidebar,
 *   - delete it anyway, uncommitted work included,
 *   - do nothing.
 *
 * Cancel is first, and therefore what Return takes: it is the rule for every
 * question whose other answers destroy something. Escape means the same thing,
 * which is what a picker's Escape already means.
 *
 * It is a picker and not an alert, for the reason in `Picker`'s docstring:
 * every choice among options in DevHub is one control, so the keys are the same
 * keys wherever the question comes from. A confirmation is a list with three
 * rows and a default.
 */

import { Picker } from "../components/shell/Picker";
import { usePicker } from "./PickerContext";

export interface WorktreeCloseSheetProps {
  readonly workspaceId: string;
  readonly label: string;
  readonly root: string;
  readonly branch?: string;
  /** Nothing when DevHub could not read the working tree at all. */
  readonly dirty?: boolean;
  readonly onDismiss: () => void;
}

export function WorktreeCloseSheet({
  workspaceId,
  label,
  root,
  branch,
  dirty,
  onDismiss,
}: WorktreeCloseSheetProps) {
  const { answerWorktreeClose } = usePicker();

  return (
    <Picker
      title={`${label} を閉じる`}
      question={
        dirty === true
          ? `${label} は未コミットの変更があるワークツリーです。フォルダをどうしますか？`
          : // Not knowing is not clean, and saying which of the two it is
            // matters: "there are changes" and "DevHub could not tell" lead to
            // different decisions.
            `${label} はワークツリーですが、未コミットの変更があるかどうか確認できませんでした。フォルダをどうしますか？`
      }
      cancelRow={{ detail: "ワークスペースを開いたままにする。" }}
      items={[
        {
          id: "close",
          label: "ワークスペースを閉じるだけ",
          detail: `${root} をディスクに残す。`,
        },
        {
          id: "delete",
          label: "ワークツリーを削除",
          detail: branch
            ? `${root} と ${branch} の未コミットの変更をすべて削除。`
            : `${root} とその中の未コミットの変更をすべて削除。`,
        },
      ]}
      onChoose={({ id }) => {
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
