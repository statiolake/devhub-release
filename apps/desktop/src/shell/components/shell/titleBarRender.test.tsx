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

import { nameWithKeys } from "../../../model/keybindings";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppAppearance, AppSnapshot } from "../../../ipc/appShell";
import type { ShellPageBridge } from "../../../ipc/contract";
import { ShellPageProvider } from "../../ShellPageContext";
import { modelCommitted } from "../../model/modelFixture";
import { bellAnchor, notificationsTitle, TitleBar } from "./TitleBar";
import {
  ON_SCRATCH,
  SCRATCH_ID,
  scratchWorkspace,
} from "../sidebar/scratchFixture";

/** The bindings in effect as main says them: one rebound from the default. */
const KEYS = {
  toggle_sidebar: ["⌘Q S"],
  navigate_back: ["⌘Q ,"],
  navigate_forward: ["⌘Q ."],
  open_notification_history: ["⌘Q ⌘M"],
};

const SNAPSHOT = {
  schemaVersion: 1,
  revision: 1,
  readiness: "ready",
  selection: { context: ON_SCRATCH },
  sidebar: { width: 248, collapsed: false },
  scratchWorkspaceId: SCRATCH_ID,
  workspaces: [scratchWorkspace()],
  keysByLine: KEYS,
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
  const runCommandLine = vi.fn(async () => null);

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
    onWorkspacePicker: () => () => undefined,
    getRepositoryStatus: async () => ({ sequence: 0, workspaces: [] }),
    onRepositoryStatus: () => () => undefined,
    runCommandLine,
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
        keepAwake={keepAwake}
        unreadNotifications={unreadNotifications}
        onDispatch={onDispatch}
      />
    </ShellPageProvider>,
  );

  return {
    onDispatch,
    runCommandLine,
    rename: async (title: string) => {
      act(() => {
        publishTitle(title);
      });
      await modelCommitted();
    },
  };
}

/** Main's answers in, and the Model's frame that commits them drawn. */
async function answered(): Promise<void> {
  await act(async () => undefined);
  await modelCommitted();
}

const button = () =>
  screen.getByRole("button", { name: "サイドバーの表示切替" });
const back = () => screen.getByRole("button", { name: "戻る" });
const forward = () => screen.getByRole("button", { name: "進む" });
const keepAwake = () => screen.getByRole("button", { name: "スリープ防止" });
const name = () => document.querySelector(".title-bar-name");

describe("the title bar DevHub draws", () => {
  afterEach(cleanup);

  it("letters the name main gave the window, and follows it", async () => {
    const bar = mount(false);
    // The name main composed, read over the wire. Nothing here builds one: a
    // second composition is a bar that can disagree with Mission Control about
    // what this window is.
    await answered();
    expect(name()).toHaveTextContent("index.ts — devhub — DevHub");

    await bar.rename("Reviewing the diff — devhub — DevHub");
    expect(name()).toHaveTextContent("Reviewing the diff — devhub — DevHub");
  });

  it("never takes the pointer for a tooltip, so a cut name is still the drag handle", async () => {
    // The whole name is the window's own title (the window menu, Mission
    // Control); a tooltip here would need the pointer, and the band under it
    // would stop moving the window.
    const bar = mount(false);
    await answered();
    await bar.rename("Running: pnpm exec vitest run — devhub — DevHub");
    expect(name()).not.toHaveAttribute("title");
    expect(name()).not.toHaveAttribute("data-cut");
    expect(name()).toHaveTextContent(
      "Running: pnpm exec vitest run — devhub — DevHub",
    );
  });

  it("says nothing at all before the first answer", async () => {
    // Not a placeholder. A bar that says "DevHub" and then says something else
    // reads as a window that changed, and it did not.
    mount(false);
    expect(name()).toHaveTextContent("");
    await answered();
  });

  it("reaches `toggle_sidebar` — the chord's own command — and nothing else", async () => {
    const bar = mount(false);
    await answered();
    act(() => {
      button().click();
    });
    expect(bar.onDispatch.mock.calls).toEqual([[{ type: "toggle_sidebar" }]]);
  });

  it("reports which way the Sidebar is", async () => {
    const expanded = mount(false);
    await answered();
    expect(button()).toHaveAttribute("aria-pressed", "true");
    expect(button()).toHaveAttribute(
      "title",
      nameWithKeys("サイドバーの表示切替", ["toggle_sidebar"], KEYS),
    );
    await expanded.rename("x");
    cleanup();

    mount(true);
    await answered();
    expect(button()).toHaveAttribute("aria-pressed", "false");
  });

  it("draws Back and Forward, disabled with nowhere to go", async () => {
    // Disabled, not hidden: the bar does not reflow as history fills.
    mount(false);
    await answered();
    expect(back()).toBeDisabled();
    expect(forward()).toBeDisabled();
    expect(back()).toHaveAttribute(
      "title",
      nameWithKeys("戻る", ["navigate_back"], KEYS),
    );
    expect(forward()).toHaveAttribute(
      "title",
      nameWithKeys("進む", ["navigate_forward"], KEYS),
    );
  });

  it("enables each arrow by the model's own answer, separately", async () => {
    mount(false, { back: true, forward: false });
    await answered();
    expect(back()).toBeEnabled();
    expect(forward()).toBeDisabled();
  });

  it("reaches `navigate_history` in the direction pressed", async () => {
    const bar = mount(false, { back: true, forward: true });
    await answered();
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
    await answered();
    act(() => {
      back().click();
    });
    expect(bar.onDispatch).not.toHaveBeenCalled();
  });

  it("reports Keep awake and flips it from either state", async () => {
    const off = mount(false, undefined, false);
    await answered();
    expect(keepAwake()).toHaveAttribute("aria-pressed", "false");
    act(() => {
      keepAwake().click();
    });
    // The command, which reads the state it flips.
    expect(off.runCommandLine.mock.calls).toEqual([["toggle_keep_awake"]]);
    expect(off.onDispatch).not.toHaveBeenCalled();
    cleanup();

    const on = mount(false, undefined, true);
    await answered();
    expect(keepAwake()).toHaveAttribute("aria-pressed", "true");
    act(() => {
      keepAwake().click();
    });
    expect(on.runCommandLine.mock.calls).toEqual([["toggle_keep_awake"]]);
  });

  it("shows the unseen notifications on the bell, and opens the history", async () => {
    const quiet = mount(false);
    await answered();
    const bell = () => screen.getByRole("button", { name: /^通知履歴/ });
    expect(bell()).not.toHaveAttribute("data-unread");
    expect(bell()).toHaveAccessibleName(notificationsTitle(0, KEYS));
    act(() => {
      bell().click();
    });
    expect(quiet.onDispatch.mock.calls).toEqual([
      [{ type: "open_notification_history" }],
    ]);
    cleanup();

    mount(false, undefined, false, 3);
    await answered();
    expect(bell()).toHaveAttribute("data-unread");
    expect(bell()).toHaveTextContent("3");
    expect(bell()).toHaveAccessibleName(
      `${notificationsTitle(0, KEYS)}: 未読 3 件`,
    );
  });

  /**
   * The history's popover points at the bell, read where the document draws
   * it when the history opens (`bellAnchor`): wherever the bar has put it by
   * then, and nothing while there is no bell to point at.
   */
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
      mount(false);
      await answered();
      expect(bellAnchor()).toEqual({
        anchor: { x: 900, y: 6, width: 28, height: 26 },
      });
      box = { left: 700.4, top: 6, width: 28, height: 26 };
      expect(bellAnchor()).toEqual({
        anchor: { x: 700, y: 6, width: 28, height: 26 },
      });
      // A bar not drawn has a bell with no box: there is none to point at.
      box = { left: 0, top: 0, width: 0, height: 0 };
      expect(bellAnchor()).toEqual({});
      // And gone with the bar.
      box = { left: 700, top: 6, width: 28, height: 26 };
      cleanup();
      expect(bellAnchor()).toEqual({});
    } finally {
      measured.mockRestore();
    }
  });
});
