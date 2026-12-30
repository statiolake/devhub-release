// @vitest-environment jsdom

import { aWorkspaceId } from "../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PickerContext, type PickerValue } from "./PickerContext";
import { snapshotOf, updated } from "./sheet.fixture";
import { WorktreeClose } from "./WorktreeClose";
import { answerNames } from "./options.testKit";
import { aPickerValue } from "./pickerValue.testKit";

const WORKSPACE_ID = aWorkspaceId("63752e9f-c93d-4d49-87f0-70f352eea8b0");

function mount(dirty: boolean | undefined) {
  const outcome = updated(snapshotOf([]));
  const dispatch = vi.fn<PickerValue["dispatch"]>(async () => outcome);
  const answerWorktreeClose = vi.fn<PickerValue["answerWorktreeClose"]>(
    async () => outcome,
  );
  const reportFailure = vi.fn<PickerValue["reportFailure"]>();
  const onDismiss = vi.fn();
  const value = aPickerValue({ dispatch, answerWorktreeClose, reportFailure });
  render(
    <PickerContext.Provider value={value}>
      <WorktreeClose
        workspaceId={WORKSPACE_ID}
        label="widget_fix"
        root="/projects/widget_fix"
        branch="feature/128-tidy"
        dirty={dirty}
        onDismiss={onDismiss}
      />
    </PickerContext.Provider>,
  );
  return { dispatch, answerWorktreeClose, reportFailure, onDismiss };
}

afterEach(cleanup);

describe("closing a worktree with something in it to lose", () => {
  it("offers three answers, with the safe one last, under Return", () => {
    mount(true);
    expect(answerNames()).toEqual([
      "削除して閉じる",
      "閉じるだけ",
      "キャンセル",
    ]);
    // Last is the default answer, and therefore what Return takes.
    expect(
      within(screen.getByRole("alertdialog")).getAllByRole("button").at(-1),
    ).toHaveAttribute("data-kind", "primary");
  });

  it("does nothing at all on Return, because Cancel is the default", () => {
    const { dispatch, answerWorktreeClose, onDismiss } = mount(true);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Enter" });
    expect(dispatch).not.toHaveBeenCalled();
    expect(answerWorktreeClose).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalled();
  });

  it("does nothing at all on Escape, which means what Cancel means", () => {
    const { dispatch, answerWorktreeClose, onDismiss } = mount(true);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(dispatch).not.toHaveBeenCalled();
    expect(answerWorktreeClose).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalled();
  });

  it("reports the second answer, and never dispatches a close itself", () => {
    const { dispatch, answerWorktreeClose, onDismiss } = mount(true);
    fireEvent.click(screen.getByRole("button", { name: "閉じるだけ" }));
    expect(answerWorktreeClose).toHaveBeenCalledWith(WORKSPACE_ID, "close");
    expect(dispatch).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalled();
  });

  it("reports the third answer, and never decides --force itself", () => {
    const { dispatch, answerWorktreeClose, onDismiss } = mount(true);
    fireEvent.click(screen.getByRole("button", { name: "削除して閉じる" }));
    expect(answerWorktreeClose).toHaveBeenCalledWith(WORKSPACE_ID, "delete");
    expect(dispatch).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalled();
  });

  it("says which of the two it is when it could not read the tree", () => {
    mount(undefined);
    expect(
      screen.getByText(
        /コミットしていない変更があるかどうか確認できませんでした/u,
      ),
    ).toBeInTheDocument();
    cleanup();
    mount(true);
    expect(
      screen.getByText(/コミットしていない変更があるワークツリーです/u),
    ).toBeInTheDocument();
  });

  it("names the folder as well as the label, and promises the branch", () => {
    mount(true);
    // Two worktrees of one repository differ by one word in a sidebar and by
    // their whole path on disk, and the path is what can actually be checked.
    expect(
      screen.getByText(
        /削除すると、\/projects\/widget_fix と feature\/128-tidy のコミットしていない変更がすべて消えます。/u,
      ),
    ).toBeInTheDocument();
  });
});
