// @vitest-environment jsdom

/**
 * The group chat at its place in a Workspace's tree: read on the
 * Workspace's port, drawn while its place is on screen, and what came read
 * once it is.
 */

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  GroupAction,
  GroupWire,
  PageHostBridge,
} from "../../ipc/contract";
import { GroupChatPage } from "./GroupPage";
import { PageHostProvider } from "./pageHostBridge";

beforeAll(() => {
  // jsdom lays nothing out: the log's end is scrolled to as in the window.
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

const GROUP: GroupWire = {
  workspaceId: "w1",
  members: [],
  others: [],
  log: [],
  queue: [],
  held: [],
  left: 2,
  budget: 2,
  unread: true,
};

function port(first: GroupWire) {
  const acts: GroupAction[] = [];
  let push: ((next: GroupWire) => void) | undefined;
  const bridge = {
    getGroup: () => Promise.resolve(first),
    onGroup: (listener: (next: GroupWire) => void) => {
      push = listener;
      return () => undefined;
    },
    groupAct: (action: GroupAction) => {
      acts.push(action);
      return Promise.resolve();
    },
  } as unknown as PageHostBridge;
  return { bridge, acts, push: (next: GroupWire) => push?.(next) };
}

function draw(bridge: PageHostBridge, visible: boolean) {
  return (
    <PageHostProvider instance={1} bridge={bridge}>
      <GroupChatPage visible={visible} />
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
