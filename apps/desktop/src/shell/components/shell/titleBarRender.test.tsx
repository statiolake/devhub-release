// @vitest-environment jsdom

/**
 * The bar DevHub draws, as a person meets it.
 *
 * Three things it owes, and each of them is a way it could be wrong without
 * looking wrong: the name it letters has to be the name main gave the window
 * and not one the page worked out for itself; its one control has to reach the
 * same `toggle_sidebar` the chord reaches, rather than a second path to the
 * same idea; and that control has to report which way the Sidebar currently
 * is, because a toggle that does not is a button you have to press to find out
 * what it does.
 */

import { displayKeys } from "../../../model/keyNotation";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppAppearance, AppSnapshot } from "../../../ipc/appShell";
import type { ShellPageBridge } from "../../../ipc/contract";
import { ShellPageProvider } from "../../ShellPageContext";
import { notificationsTitle, TitleBar } from "./TitleBar";
import {
  ON_SCRATCH,
  SCRATCH_ID,
  scratchWorkspace,
} from "../sidebar/scratchFixture";

const SNAPSHOT = {
  schemaVersion: 1,
  revision: 1,
  readiness: "ready",
  selection: { context: ON_SCRATCH, presentation: "full" },
  sidebar: { width: 248, collapsed: false },
  scratchWorkspaceId: SCRATCH_ID,
  workspaces: [scratchWorkspace()],
} as unknown as AppSnapshot;

const APPEARANCE = {
  sequence: 1,
  titleBar: "shown",
} as unknown as AppAppearance;

function mount(
  collapsed: boolean,
  history: { back: boolean; forward: boolean } = {
    back: false,
    forward: false,
  },
  keepAwake = false,
  unreadNotifications = 0,
) {
  let publishTitle: (title: string) => void = () => undefined;
  const onDispatch = vi.fn();
  const onBellArea = vi.fn();

  const client = {
    getSnapshot: async () => SNAPSHOT,
    getAppearance: async () => APPEARANCE,
    getAgentProfiles: async () => ({ sequence: 1, profiles: [] }),
    replay: async () => ({ cursor: 0, events: [], snapshot: SNAPSHOT }),
    dispatch: vi.fn(async () => ({ kind: "updated", snapshot: SNAPSHOT })),
    onSnapshot: () => () => undefined,
    onTheme: () => () => undefined,
    onAppearance: () => () => undefined,
    getWindowTitle: async () => "index.ts — devhub — DevHub",
    onWindowTitle: (listener: (title: string) => void) => {
      publishTitle = listener;
      return () => undefined;
    },
    onAgentProfiles: () => () => undefined,
    onAppCondition: () => () => undefined,
    onNativeError: () => () => undefined,
    onWorkspacePicker: () => () => undefined,
    getRepositoryStatus: async () => ({ sequence: 0, workspaces: [] }),
    onRepositoryStatus: () => () => undefined,
  } as unknown as ShellPageBridge;

  // The bridge is what a page has, so the fake is installed the way the
  // preload installs the real one.
  window.devhub = client;
  render(
    <ShellPageProvider>
      <TitleBar
        sidebarCollapsed={collapsed}
        canGoBack={history.back}
        canGoForward={history.forward}
        sideShown={false}
        sideAvailable={true}
        keepAwake={keepAwake}
        unreadNotifications={unreadNotifications}
        onDispatch={onDispatch}
        onBellArea={onBellArea}
      />
    </ShellPageProvider>,
  );

  return {
    onDispatch,
    onBellArea,
    rename: (title: string) =>
      act(() => {
        publishTitle(title);
      }),
  };
}

const button = () => screen.getByRole("button", { name: "Toggle Sidebar" });
const back = () => screen.getByRole("button", { name: "Back" });
const forward = () => screen.getByRole("button", { name: "Forward" });
const keepAwake = () => screen.getByRole("button", { name: "Keep Awake" });
const name = () => document.querySelector(".title-bar-name");

describe("the title bar DevHub draws", () => {
  afterEach(cleanup);

  it("letters the name main gave the window, and follows it", async () => {
    const bar = mount(false);
    // The name main composed, read over the wire. Nothing here builds one: a
    // second composition is a bar that can disagree with Mission Control about
    // what this window is.
    await act(async () => undefined);
    expect(name()).toHaveTextContent("index.ts — devhub — DevHub");

    bar.rename("Reviewing the diff — devhub — DevHub");
    expect(name()).toHaveTextContent("Reviewing the diff — devhub — DevHub");
  });

  it("carries the whole name as its tooltip, for when it is cut to fit", async () => {
    const bar = mount(false);
    await act(async () => undefined);
    expect(name()).toHaveAttribute("title", "index.ts — devhub — DevHub");
    bar.rename("Running: pnpm exec vitest run — devhub — DevHub");
    expect(name()).toHaveAttribute(
      "title",
      "Running: pnpm exec vitest run — devhub — DevHub",
    );
  });

  it("says nothing at all before the first answer", async () => {
    // Not a placeholder. A bar that says "DevHub" and then says something else
    // reads as a window that changed, and it did not.
    mount(false);
    expect(name()).toHaveTextContent("");
    await act(async () => undefined);
  });

  it("reaches `toggle_sidebar` — the chord's own command — and nothing else", async () => {
    const bar = mount(false);
    await act(async () => undefined);
    act(() => {
      button().click();
    });
    expect(bar.onDispatch.mock.calls).toEqual([[{ type: "toggle_sidebar" }]]);
  });

  it("reports which way the Sidebar is", async () => {
    const expanded = mount(false);
    await act(async () => undefined);
    expect(button()).toHaveAttribute("aria-pressed", "true");
    expect(button()).toHaveAttribute(
      "title",
      displayKeys("Toggle Sidebar (Cmd+Q B)"),
    );
    expanded.rename("x");
    cleanup();

    mount(true);
    await act(async () => undefined);
    expect(button()).toHaveAttribute("aria-pressed", "false");
  });

  it("draws Back and Forward, disabled with nowhere to go", async () => {
    // Disabled, not hidden: the bar does not reflow as history fills.
    mount(false);
    await act(async () => undefined);
    expect(back()).toBeDisabled();
    expect(forward()).toBeDisabled();
    expect(back()).toHaveAttribute("title", displayKeys("Back (Cmd+[)"));
    expect(forward()).toHaveAttribute("title", displayKeys("Forward (Cmd+])"));
  });

  it("enables each arrow by the model's own answer, separately", async () => {
    mount(false, { back: true, forward: false });
    await act(async () => undefined);
    expect(back()).toBeEnabled();
    expect(forward()).toBeDisabled();
  });

  it("reaches `navigate_history` in the direction pressed", async () => {
    const bar = mount(false, { back: true, forward: true });
    await act(async () => undefined);
    act(() => {
      back().click();
      forward().click();
    });
    expect(bar.onDispatch.mock.calls).toEqual([
      [{ type: "navigate_history", direction: "back" }],
      [{ type: "navigate_history", direction: "forward" }],
    ]);
  });

  it("dispatches nothing from a disabled arrow", async () => {
    const bar = mount(false);
    await act(async () => undefined);
    act(() => {
      back().click();
    });
    expect(bar.onDispatch).not.toHaveBeenCalled();
  });

  it("reports Keep awake and flips it from either state", async () => {
    const off = mount(false, undefined, false);
    await act(async () => undefined);
    expect(keepAwake()).toHaveAttribute("aria-pressed", "false");
    act(() => {
      keepAwake().click();
    });
    expect(off.onDispatch.mock.calls).toEqual([
      [{ type: "keep_awake", on: true }],
    ]);
    cleanup();

    const on = mount(false, undefined, true);
    await act(async () => undefined);
    expect(keepAwake()).toHaveAttribute("aria-pressed", "true");
    act(() => {
      keepAwake().click();
    });
    expect(on.onDispatch.mock.calls).toEqual([
      [{ type: "keep_awake", on: false }],
    ]);
  });

  it("shows the unseen notifications on the bell, and opens the history", async () => {
    const quiet = mount(false);
    await act(async () => undefined);
    const bell = () =>
      screen.getByRole("button", { name: /^Notification History/ });
    expect(bell()).not.toHaveAttribute("data-unread");
    expect(bell()).toHaveAccessibleName(notificationsTitle(0));
    act(() => {
      bell().click();
    });
    expect(quiet.onDispatch.mock.calls).toEqual([
      [{ type: "open_notification_history" }],
    ]);
    cleanup();

    mount(false, undefined, false, 3);
    await act(async () => undefined);
    expect(bell()).toHaveAttribute("data-unread");
    expect(bell()).toHaveTextContent("3");
    expect(bell()).toHaveAccessibleName(`${notificationsTitle(0)}: 3 unread`);
  });

  it("says where the bell is, for the history's popover to point at", async () => {
    // jsdom lays nothing out, so the bell's box is given here: where the bar
    // put it, and then where it is after the window narrowed.
    let box = { left: 900, top: 6, width: 28, height: 26 };
    const measured = vi
      .spyOn(HTMLButtonElement.prototype, "getBoundingClientRect")
      .mockImplementation(
        () =>
          ({
            ...box,
            right: box.left + box.width,
            bottom: box.top + box.height,
            x: box.left,
            y: box.top,
          }) as DOMRect,
      );
    try {
      const bar = mount(false);
      await act(async () => undefined);
      expect(bar.onBellArea.mock.calls).toEqual([
        [{ x: 900, y: 6, width: 28, height: 26 }],
      ]);
      box = { left: 700.4, top: 6, width: 28, height: 26 };
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      // Said once more for the move, and not again for a resize that moved
      // nothing.
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      expect(bar.onBellArea.mock.calls.slice(1)).toEqual([
        [{ x: 700, y: 6, width: 28, height: 26 }],
      ]);
      // A bar not drawn has a bell with no box: there is none to point at.
      box = { left: 0, top: 0, width: 0, height: 0 };
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      expect(bar.onBellArea).toHaveBeenLastCalledWith(null);
      // And gone with the bar.
      box = { left: 700, top: 6, width: 28, height: 26 };
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      cleanup();
      expect(bar.onBellArea).toHaveBeenLastCalledWith(null);
    } finally {
      measured.mockRestore();
    }
  });
});
