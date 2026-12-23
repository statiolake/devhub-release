// @vitest-environment jsdom

/**
 * The sheet that stands between a template and an agent's keyboard.
 *
 * Its whole reason to exist is that it is up *while the agent is starting*, so
 * every case here is about the two waits being independent: it must not send
 * on its own, it must send what the person left in the field rather than what
 * DevHub rendered, and it must say so out loud when the agent it was for is not
 * there any more — the one outcome that a sheet closing quietly would turn into
 * a message somebody believes they sent.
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
import { InjectionReview } from "./InjectionReview";
import { errorWireAt, NamedFailure, withSummary } from "../../model/failure";
import { hostPlatform } from "../../model/keyNotation";
import {
  AGENT_ID,
  agentWire,
  installBridge,
  snapshotOf,
  updated,
} from "./sheet.fixture";

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */
const SUBMIT = hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };

const INJECTION_ID = "1a2b3c4d-1f37-4a1f-9b3d-1b0a5a5c6d7e";

const TEMPLATE = "read this Issue and implement it\nhttps://example.test/1\n";

/** The Agent whose message is reviewed, as it stands: starting it goes on meanwhile. */
function snapshotWith(agent: "idle" | "running" | "gone") {
  return snapshotOf(
    agent === "gone"
      ? []
      : [
          agentWire({
            close: { kind: agent },
          }),
        ],
  );
}

function mount(
  snapshot: AppSnapshotWire,
  given: Partial<ShellBridge> = {},
  text = TEMPLATE,
): { readonly onDismiss: () => void } {
  const onDismiss = vi.fn();
  installBridge(snapshot, given);
  render(
    <PickerProvider>
      <InjectionReview
        agentId={AGENT_ID}
        injectionId={INJECTION_ID}
        actionName="Issue に取り組む"
        text={text}
        onDismiss={onDismiss}
      />
    </PickerProvider>,
  );
  return { onDismiss };
}

afterEach(cleanup);

describe("reviewing what DevHub is about to say", () => {
  it("shows the rendered template, with its line breaks, ready to edit", () => {
    mount(snapshotWith("idle"));
    const field = screen.getByLabelText("送信するメッセージ");
    expect(field).toHaveValue(TEMPLATE);
    expect(field.tagName).toBe("TEXTAREA");
    expect(screen.getByText("送信前にプロンプトを確認")).toBeVisible();
  });

  it("says which variable has no value, and nothing of the person's own braces", () => {
    mount(snapshotWith("idle"), {}, "{{ISSUE_URL}} {{MINE}}");
    const note = screen.getByRole("status");
    expect(note).toHaveTextContent("{{ISSUE_URL}} に入る値がありません。");
    expect(note).not.toHaveTextContent("MINE");
    cleanup();
    mount(snapshotWith("idle"));
    expect(screen.getByRole("status")).not.toHaveTextContent("値がありません");
  });

  /**
   * The keyboard is in the field, not in the field's general direction.
   *
   * Reported as "I have to click into the textarea first". Half of it was main
   * handing the modal layer the keyboard only on the pass where it arrived
   * (`modalKeyboard.test.ts`); the other half is here — the sheet's own field
   * has to be what holds it, including on the render where the field first
   * exists rather than only on the mount, and again if the page is handed the
   * keyboard back with nothing in it focused.
   */
  it("puts the caret in the message, at the end of the template", () => {
    mount(snapshotWith("idle"));
    const field = screen.getByLabelText(
      "送信するメッセージ",
    ) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(TEMPLATE.length);
    expect(field.selectionEnd).toBe(TEMPLATE.length);
  });

  it("takes the field back when the page is given the keyboard with nothing in it", () => {
    mount(snapshotWith("idle"));
    const field = screen.getByLabelText("送信するメッセージ");

    // What switching away from DevHub and back leaves behind: the page has the
    // keyboard again and nothing inside it is focused.
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.focus(window);

    expect(document.activeElement).toBe(field);
  });

  it("sends what the person left in the field, not what was rendered", async () => {
    const running = snapshotWith("idle");
    const confirmInjection = vi.fn(async () => updated(running));
    const { onDismiss } = mount(running, { confirmInjection });
    fireEvent.change(screen.getByLabelText("送信するメッセージ"), {
      target: { value: "do it my way instead" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => {
      expect(confirmInjection).toHaveBeenCalledWith(
        AGENT_ID,
        INJECTION_ID,
        "do it my way instead",
      );
    });
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  it("takes Command-Return, because Return is a newline here", async () => {
    const running = snapshotWith("idle");
    const confirmInjection = vi.fn(async () => updated(running));
    mount(running, { confirmInjection });
    const field = screen.getByLabelText("送信するメッセージ");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(confirmInjection).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
    await waitFor(() => {
      expect(confirmInjection).toHaveBeenCalled();
    });
  });

  /**
   * Escape cancels the message and only the message. The agent was started for
   * a reason, and deciding against a sentence is not deciding against it.
   */
  it("cancels the message on Escape without sending anything", async () => {
    const running = snapshotWith("idle");
    const cancelInjection = vi.fn(async () => updated(running));
    const confirmInjection = vi.fn();
    const { onDismiss } = mount(running, { cancelInjection, confirmInjection });
    fireEvent.keyDown(screen.getByLabelText("送信するメッセージ"), {
      key: "Escape",
    });
    await waitFor(() => {
      expect(cancelInjection).toHaveBeenCalledWith(AGENT_ID, INJECTION_ID);
    });
    expect(confirmInjection).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  /**
   * The launch failed, or somebody stopped it. Closing quietly here is the one
   * ending that leaves a person believing their message went.
   */
  it("says so, and refuses to send, when the agent has ended", async () => {
    const { onDismiss } = mount(snapshotWith("gone"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /エージェントは閉じられた/u,
    );
    expect(screen.getByRole("button", { name: "送信" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "閉じる" })).toBeVisible();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("says it once: the alert takes the waiting line's place", async () => {
    mount(snapshotWith("gone"));
    await screen.findByRole("alert");
    expect(screen.getAllByText(/エージェントは閉じられた/u)).toHaveLength(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says a refused send in its own words, once, and keeps the sheet", async () => {
    const running = snapshotWith("idle");
    // A named failure crosses IPC as its wire, serialised into the message.
    const said = "そのメッセージはもう待機していません。";
    const confirmInjection = vi.fn(async () => {
      throw new NamedFailure(
        withSummary(errorWireAt("workspace_unavailable"), said),
      );
    });
    const { onDismiss } = mount(running, { confirmInjection });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "送信" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    expect((await screen.findByRole("alert")).textContent).toBe(said);
    expect(screen.getAllByText(said)).toHaveLength(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("says so when the agent stopped while the sheet stood", async () => {
    mount(snapshotWith("running"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /もう実行されていない/u,
    );
  });

  /**
   * "I have not been told yet" is not "the agent is gone". The picker page's
   * projection is in flight while this mounts, and reading the two as one thing
   * would put a failure on screen for every message DevHub ever queues.
   */
  it("does not call an agent missing before the projection has arrived", () => {
    mount(snapshotWith("idle"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "送信" })).toBeEnabled();
  });
});
