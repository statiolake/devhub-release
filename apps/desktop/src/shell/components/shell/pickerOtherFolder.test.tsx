// @vitest-environment jsdom

/**
 * "Other…" — the answer no source covers — as a row.
 *
 * It was a button in the picker's footer, and a footer button in this control
 * is `tabIndex={-1}` because focus stays in the field for as long as the sheet
 * stands. So the one answer for a folder DevHub does not know about was the
 * one answer only a mouse could give. Every other answer here is a row; the
 * arrows reach a row and Return takes it, and that is the whole fix.
 */

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PickerContext } from "../../picker/PickerContext";
import { WorkspacePicker } from "./WorkspacePicker";
import { aPickerValue } from "../../picker/pickerValue.testKit";

afterEach(cleanup);

function mount(chosenFolder: string | null = "/elsewhere/thing") {
  const chooseWorkspaceFolder = vi
    .fn()
    .mockResolvedValue(chosenFolder ?? undefined);
  const selectWorkspacePicker = vi.fn().mockResolvedValue(undefined);
  const value = aPickerValue({
    selectWorkspacePicker,
    chooseWorkspaceFolder,
  });
  render(
    <PickerContext.Provider value={value}>
      <WorkspacePicker onDismiss={vi.fn()} />
    </PickerContext.Provider>,
  );
  return { chooseWorkspaceFolder, selectWorkspacePicker };
}

/** The rows, in the order the arrows and Return walk them. */
function rows(): string[] {
  return screen
    .getAllByRole("option")
    .map((row) => row.querySelector(".mac-list-title")?.textContent ?? "");
}

describe('the picker\'s "Other…"', () => {
  it("is a row, and the last of the ones that do something", async () => {
    mount();
    await screen.findByText("その他…");
    expect(rows()).toEqual([
      "新しいプロジェクト…",
      "プロジェクトをクローン…",
      "SSH: 接続…",
      "その他…",
    ]);
  });

  it("is reachable and takeable with the keyboard alone", async () => {
    const { chooseWorkspaceFolder, selectWorkspacePicker } = mount();
    await screen.findByText("その他…");
    const field = screen.getByRole("textbox");
    // Three presses from the first row to the last, then Return — no pointer.
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => {
      expect(chooseWorkspaceFolder).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(selectWorkspacePicker).toHaveBeenCalledWith(
        "/elsewhere/thing",
        false,
      );
    });
  });

  it("opens nothing when the native chooser was cancelled", async () => {
    const { chooseWorkspaceFolder, selectWorkspacePicker } = mount(null);
    await screen.findByText("その他…");
    fireEvent.click(screen.getByText("その他…"));
    await waitFor(() => {
      expect(chooseWorkspaceFolder).toHaveBeenCalledTimes(1);
    });
    expect(selectWorkspacePicker).not.toHaveBeenCalled();
  });

  it("leaves no button under the list for it", async () => {
    mount();
    await screen.findByText("その他…");
    expect(document.querySelector(".picker-actions")).toBeNull();
    expect(document.querySelectorAll(".picker-footer button")).toHaveLength(0);
  });
});
