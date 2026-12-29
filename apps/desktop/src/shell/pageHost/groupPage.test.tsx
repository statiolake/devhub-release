// @vitest-environment jsdom

/**
 * The group chat at its place in a Workspace's tree: read on the
 * Workspace's port, drawn while its place is on screen, and what came read
 * once it is.
 */

import { aGroupWire } from "../../ipc/group.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageHostBridge } from "../../ipc/contract";
import type { GroupAction, GroupWire } from "../../ipc/group";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit";
import type { DraftFor } from "../../model/draft";
import { DRAFT_REPORT_MS } from "../draftReport";
import { scrollerGeometry } from "../conversation/scrollerGeometry.testKit";
import { GroupChatPage } from "./GroupPage";
import { PageHostProvider } from "./pageHostBridge";
import { fakeOf } from "../../model/fake.testKit";

afterEach(cleanup);

const GROUP: GroupWire = aGroupWire({
  workspaceId: aWorkspaceId("w1"),
  left: 2,
  budget: 2,
  unread: true,
});

function port(first: GroupWire, kept = "") {
  const drafts: string[] = [];
  let answer: () => Promise<void> = () => Promise.resolve();
  const acts: GroupAction[] = [];
  let push: ((next: GroupWire) => void) | undefined;
  const bridge = fakeOf<PageHostBridge>("PageHostBridge", {
    onGroup: (listener: (next: GroupWire) => void) => {
      push = listener;
      listener(first);
      return () => undefined;
    },
    groupAct: (action: GroupAction) => {
      acts.push(action);
      return answer();
    },
    frames: undefined,
  });
  window.devhub = {
    ...(window.devhub as object),
    getDraft: () => Promise.resolve(kept),
    beginDraft: () => Promise.resolve(kept),
    onDraftElsewhere: () => () => undefined,
    saveDraft: (_of: DraftFor, words: string) => {
      drafts.push(words);
      return Promise.resolve(true);
    },
  };
  return {
    bridge,
    acts,
    drafts,
    /** What the next acts are answered with. */
    answers: (next: () => Promise<void>) => {
      answer = next;
    },
    push: (next: GroupWire) => push?.(next),
  };
}

function draw(bridge: PageHostBridge, visible: boolean) {
  return (
    <PageHostProvider instance={1} bridge={bridge}>
      <GroupChatPage workspaceId={aWorkspaceId("w1")} visible={visible} />
    </PageHostProvider>
  );
}

describe("the group chat as a page", () => {
  it("draws nothing and reads nothing while its place is off screen; on screen, it is drawn and what came is read", async () => {
    const { bridge, acts } = port(GROUP);
    const drawn = render(draw(bridge, false));
    await act(() => Promise.resolve());
    expect(document.querySelector(".group")).toBeNull();
    expect(acts).toEqual([]);
    drawn.rerender(draw(bridge, true));
    await act(() => Promise.resolve());
    expect(document.querySelector(".group")).not.toBeNull();
    expect(acts).toEqual([{ kind: "read" }]);
  });

  it("says on an empty group what it is for and how to begin, naming the menu only where it is", async () => {
    const { bridge, push } = port({ ...GROUP, unread: false });
    render(draw(bridge, true));
    await act(() => Promise.resolve());
    const line = () => document.querySelector(".group .mac-empty")?.textContent;
    expect(line()).toContain("1 つの会話で話す場所です");
    expect(line()).toContain("このワークスペースの GUI エージェントだけ");
    // Nobody to add: the menu is not there yet.
    expect(screen.queryByLabelText("メンバーを追加")).toBeNull();
    expect(line()).toContain("エージェントを始めると");
    act(() => {
      push({
        ...GROUP,
        unread: false,
        others: [{ agentId: anAgentId("a1"), name: "Claude" }],
      });
    });
    expect(screen.queryByLabelText("メンバーを追加")).not.toBeNull();
    expect(line()).toContain("「メンバーを追加…」で加えてから");
  });

  it("stays where its log is read as answers come, and goes to its end by the button or a message sent", async () => {
    const full: GroupWire = {
      ...GROUP,
      unread: false,
      members: [
        {
          agentId: anAgentId("a1"),
          handle: "claude",
          name: "Claude",
          kind: "claude",
          status: "idle",
        },
      ],
    };
    const said = (n: number) => ({
      kind: "note" as const,
      n,
      at: n,
      text: `n${String(n)}`,
    });
    const { bridge, push } = port(
      { ...GROUP, unread: false, log: [said(1)] },
      "hi",
    );
    render(draw(bridge, true));
    await act(() => Promise.resolve());
    const log = screen.getByRole("log");
    const box = scrollerGeometry(log);
    box.wheelTo(300);
    const more = (n: number) =>
      act(() => {
        push({ ...full, log: [said(1), said(n)] });
      });
    more(2);
    expect(box.top).toBe(300);
    fireEvent.click(screen.getByRole("button", { name: "新しい出力" }));
    expect(box.top).toBe(box.bottom());
    expect(screen.queryByRole("button", { name: "最新" })).toBeNull();
    box.wheelTo(300);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hi" } });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    expect(box.top).toBe(box.bottom());
  });

  it("follows what main pushes", async () => {
    const { bridge, acts, push } = port({ ...GROUP, unread: false });
    render(draw(bridge, true));
    await act(() => Promise.resolve());
    expect(acts).toEqual([]);
    act(() => {
      push({ ...GROUP, unread: true });
    });
    expect(acts).toEqual([{ kind: "read" }]);
    expect(screen.queryByText("グループを読み込み中…")).toBeNull();
  });
});

describe("the group's draft", () => {
  const JOINED: GroupWire = {
    ...GROUP,
    unread: false,
    members: [
      {
        agentId: anAgentId("a1"),
        handle: "claude",
        name: "Claude",
        kind: "claude",
        status: "idle",
      },
    ],
  };
  const settle = () => act(() => Promise.resolve());
  const box = () =>
    screen.getByLabelText<HTMLTextAreaElement>("グループへのメッセージ");
  const type = (value: string) => {
    fireEvent.change(box(), { target: { value } });
  };
  const send = () => {
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
  };

  it("is there when the page is off screen and back, its caret in its place", async () => {
    const { bridge } = port(JOINED);
    const drawn = render(draw(bridge, true));
    await settle();
    type("half a thought");
    box().setSelectionRange(4, 4);
    fireEvent.select(box());
    drawn.rerender(draw(bridge, false));
    expect(document.querySelector("textarea")).toBeNull();
    drawn.rerender(draw(bridge, true));
    expect(box()).toHaveValue("half a thought");
    expect(box().selectionStart).toBe(4);
  });

  it("is told to main as it is typed, on screen or not, and at once when the page goes", async () => {
    vi.useFakeTimers();
    try {
      const { bridge, drafts } = port(JOINED, "kept");
      const drawn = render(draw(bridge, true));
      await settle();
      expect(box()).toHaveValue("kept");
      // The interval that began as main's words came is over: none of it is told.
      act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
      expect(drafts).toEqual([]);
      type("kept, and");
      type("kept, and more");
      drawn.rerender(draw(bridge, false));
      expect(drafts).toEqual(["kept, and"]);
      act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
      expect(drafts).toEqual(["kept, and", "kept, and more"]);
      drawn.rerender(draw(bridge, true));
      type("the last");
      type("the last of it");
      drawn.unmount();
      // The interval of the report before is not over: once, with all of it.
      expect(drafts.slice(2)).toEqual(["the last of it"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says who answers what is typed: nobody without a mention, everyone by @全員", async () => {
    const { bridge } = port(JOINED, "hello");
    render(draw(bridge, true));
    await settle();
    expect(screen.getByText(/宛先なし: 誰も答えない/u)).toBeInTheDocument();
    type("@全員 hello");
    expect(screen.getByText(/宛先: 全員/u)).toBeInTheDocument();
  });

  it("is cleared once main has the message", async () => {
    const { bridge, acts, drafts } = port(JOINED, "hello");
    render(draw(bridge, true));
    await settle();
    send();
    expect(box()).toHaveValue("");
    // Until it is answered its words are main's to keep.
    expect(drafts).toEqual([]);
    await settle();
    expect(acts).toEqual([{ kind: "send", text: "hello" }]);
    expect(drafts).toEqual([""]);
  });

  it("comes back, ahead of what was typed since, when the message was refused", async () => {
    const { bridge, answers, drafts } = port(JOINED, "@zed hello");
    const raiseFailure = vi.fn();
    vi.stubGlobal("devhub", {
      ...(window.devhub as object),
      raiseFailure,
    });
    try {
      let refuse: (why: Error) => void = () => undefined;
      answers(
        () =>
          new Promise((_, reject) => {
            refuse = reject;
          }),
      );
      render(draw(bridge, true));
      await settle();
      send();
      type("and this");
      await act(async () => {
        refuse(new Error("no member"));
        await Promise.resolve();
      });
      expect(box()).toHaveValue("@zed hello\n\nand this");
      expect(raiseFailure).toHaveBeenCalledTimes(1);
      expect(drafts).not.toContain("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("goes with a group taken back whole", async () => {
    const { bridge, push } = port(JOINED, "words");
    render(draw(bridge, true));
    await settle();
    act(() => {
      push({ ...GROUP, unread: false });
    });
    expect(box()).toHaveValue("");
  });

  it("is where the page's keys go, once there is somebody to write to", async () => {
    const { bridge, push } = port({ ...GROUP, unread: false });
    render(draw(bridge, true));
    await settle();
    expect(box()).not.toHaveAttribute("data-focus-home");
    act(() => {
      push(JOINED);
    });
    expect(box()).toHaveAttribute("data-focus-home");
  });

  it("has the keyboard once a member's name is changed or left as it was", async () => {
    const { bridge, acts, push } = port({ ...GROUP, unread: false });
    render(
      <div data-region-key="workspace:w1" tabIndex={-1}>
        {draw(bridge, true)}
      </div>,
    );
    await settle();
    act(() => {
      push(JOINED);
    });
    const { handle, agentId } = JOINED.members[0]!;
    const rename = (key: string, words: string) => {
      fireEvent.doubleClick(screen.getByText(handle));
      const field = screen.getByLabelText(`${handle} のハンドル`);
      expect(field).toHaveFocus();
      fireEvent.change(field, { target: { value: words } });
      // A Return the input method takes names nothing.
      fireEvent.keyDown(field, { key, isComposing: true });
      expect(field).toHaveFocus();
      fireEvent.keyDown(field, { key });
      expect(box()).toHaveFocus();
    };
    rename("Escape", "other");
    expect(acts).toEqual([]);
    rename("Enter", "other");
    expect(acts).toEqual([{ kind: "rename", agentId, handle: "other" }]);
    // Left for elsewhere, what was typed is the handle too.
    fireEvent.doubleClick(screen.getByText(handle));
    const field = screen.getByLabelText(`${handle} のハンドル`);
    fireEvent.change(field, { target: { value: "third" } });
    act(() => {
      field.blur();
    });
    expect(acts.slice(1)).toEqual([
      { kind: "rename", agentId, handle: "third" },
    ]);
  });

  it("offers the handles as the composer its commands: what is typed first, put away by Escape, taken at the caret", async () => {
    const { bridge, push } = port({ ...GROUP, unread: false });
    render(draw(bridge, true));
    await act(() => Promise.resolve());
    act(() => {
      push(JOINED);
    });
    const { handle } = JOINED.members[0]!;
    const list = () => screen.queryByRole("listbox");
    fireEvent.change(box(), { target: { value: `@${handle.slice(-2)}` } });
    expect(list()).toHaveTextContent(`@${handle}`);
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(list()).toBeNull();
    // Put away, Return is the field's.
    expect(fireEvent.keyDown(box(), { key: "Enter" })).toBe(true);
    fireEvent.change(box(), { target: { value: `@${handle.slice(0, 2)}` } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box()).toHaveValue(`@${handle} `);
  });

  it("takes the budget as it is left or given, not as it is typed", async () => {
    const { bridge, acts, push } = port({ ...GROUP, unread: false });
    render(draw(bridge, true));
    await act(() => Promise.resolve());
    act(() => {
      push(JOINED);
    });
    const field = screen.getByLabelText("1 ラウンドに指名で始まるターン数");
    const type = (value: string) =>
      fireEvent.change(field, { target: { value } });
    type("");
    type("1");
    type("12");
    expect(acts).toEqual([]);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(acts).toEqual([{ kind: "budget", budget: 12 }]);
    // Emptied and left, or given up, it is what it was.
    type("");
    fireEvent.blur(field);
    type("7");
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.blur(field);
    expect(field).toHaveValue(JOINED.budget);
    expect(acts).toHaveLength(1);
  });
});
