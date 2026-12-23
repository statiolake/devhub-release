// @vitest-environment jsdom

/**
 * Renaming an Agent: a picker, like every other question.
 *
 * What is checked here is the keyboard, which is what the picker is for: the
 * field starts with the name the Agent has, Return takes the row that means
 * "what I typed", Escape cancels, and an empty field offers no row at all,
 * which is how an empty name is refused.
 *
 * The picker page's projection arrives after the first render, always, so the
 * transport here answers late the way the real one does.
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
import type { ShellBridge } from "../../ipc/contract";
import type { AppSnapshotWire } from "../../ipc/appShell";
import { PickerProvider } from "./PickerContext";
import { AgentRename } from "./AgentRename";
import {
  AGENT_ID,
  agentWire,
  installBridge,
  snapshotOf,
  updated,
} from "./sheet.fixture";

// jsdom implements no layout, so it has no `scrollIntoView`. Keeping the
// selected row visible is the picker's job and not this file's subject.
Element.prototype.scrollIntoView = vi.fn();

function snapshotWith(control: "idle" | "running" | "gone") {
  return snapshotOf(
    control === "gone" ? [] : [agentWire({ close: { kind: control } })],
  );
}

function mount(
  snapshot: AppSnapshotWire,
  onDismiss: () => void,
  dispatch = vi.fn<ShellBridge["dispatch"]>(async () => updated(snapshot)),
) {
  installBridge(snapshot, { dispatch });
  render(
    <PickerProvider>
      <AgentRename agentId={AGENT_ID} onDismiss={onDismiss} />
    </PickerProvider>,
  );
  return dispatch;
}

/** The picker's one field, once the projection has put the sheet on screen. */
async function field(): Promise<HTMLElement> {
  return await waitFor(() =>
    screen.getByRole("textbox", { name: "エージェント名" }),
  );
}

describe("renaming an Agent", () => {
  afterEach(cleanup);

  it("starts with the name the Agent already has", async () => {
    mount(snapshotWith("idle"), vi.fn());
    expect(await field()).toHaveValue("claude 1");
  });

  it("renames on Return, the way every other picker chooses a row", async () => {
    const onDismiss = vi.fn();
    const dispatch = mount(snapshotWith("idle"), onDismiss);
    const input = await field();

    fireEvent.change(input, { target: { value: "reviewer" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "rename_agent",
        agentId: AGENT_ID,
        name: "reviewer",
      });
    });
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  it("cancels on Escape without renaming anything", async () => {
    const onDismiss = vi.fn();
    const dispatch = mount(snapshotWith("idle"), onDismiss);

    fireEvent.keyDown(await field(), { key: "Escape" });

    expect(onDismiss).toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  /**
   * An empty field is not a name, and the picker says so by having no row to
   * take — which is the same refusal the disabled button was, in the vocabulary
   * this control already has.
   */
  it("offers nothing to take while the field is empty", async () => {
    const onDismiss = vi.fn();
    const dispatch = mount(snapshotWith("idle"), onDismiss);
    const input = await field();

    fireEvent.change(input, { target: { value: "" } });
    expect(screen.queryByRole("option")).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(dispatch).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("keeps the sheet up, with what was typed, when the rename is refused", async () => {
    const onDismiss = vi.fn();
    const refuse = vi.fn<ShellBridge["dispatch"]>(() =>
      Promise.reject(new Error("no such name")),
    );
    mount(snapshotWith("idle"), onDismiss, refuse);
    const input = await field();

    fireEvent.change(input, { target: { value: "reviewer" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(
        screen.getByText(
          "エージェント名を変更できませんでした。もう一度お試しください。",
        ),
      ).toBeInTheDocument();
    });
    expect(onDismiss).not.toHaveBeenCalled();
    // Re-asked, not left locked on the row it took: the field is answering
    // again and still holds what was typed.
    expect(await field()).toHaveValue("reviewer");
  });

  it.each([
    ["   ", "空白だけの名前は使えません。"],
    ["a".repeat(257), "256 文字以内の名前にしてください。"],
    ["a\0b", "名前に使えない文字が含まれています。"],
  ])(
    "says what is wrong with a name that cannot be one",
    async (name, said) => {
      const dispatch = mount(snapshotWith("idle"), vi.fn());
      const input = await field();

      fireEvent.change(input, { target: { value: name } });
      fireEvent.keyDown(input, { key: "Enter" });

      expect(await screen.findByText(said)).toBeInTheDocument();
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it("stops asking once the Agent it renames is gone", async () => {
    const onDismiss = vi.fn();
    mount(snapshotWith("gone"), onDismiss);
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  it("stops asking once the Agent is no longer running", async () => {
    const onDismiss = vi.fn();
    mount(snapshotWith("running"), onDismiss);
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  /**
   * The projection is in flight when the sheet mounts. "I have not been told"
   * is not "the Agent is gone", and reading them as one thing would close the
   * sheet on the frame it opens.
   */
  it("does not dismiss before the projection has arrived", () => {
    const onDismiss = vi.fn();
    mount(snapshotWith("gone"), onDismiss);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
