// @vitest-environment jsdom

/**
 * A failure that began on this page.
 *
 * Half of a rule with exactly two halves. This page raises what originated in
 * it — its root handler, and the intents it started — and draws nothing: main
 * reports it on its notice board, whose toasts another page draws. How long it
 * then stays on screen is the board's rule (`main/shell/noticeBoard.ts`), and
 * `toasts/toast.test.tsx` is where it is asserted.
 *
 * "A failure happened" is this page's to raise; "a failure arrived" is not. A
 * page that raised what arrived would send it round main and back for the rest
 * of the session.
 */

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppAppearanceWire, AppSnapshotWire } from "../ipc/appShell";
import type { AppErrorWire } from "../ipc/failure";
import { ShellPageProvider } from "./ShellPageContext";
import type { ShellPageBridge } from "../ipc/contract";
import { useShellPage } from "./ShellPageContext";
import {
  ON_SCRATCH,
  SCRATCH_ID,
  scratchWorkspace,
} from "./components/sidebar/scratch.fixture";
import { stands } from "./state.fixture";
import { fakeOf } from "../model/fake.testKit";

const SNAPSHOT = {
  schemaVersion: 1,
  revision: 1,
  readiness: "ready",
  selection: { context: ON_SCRATCH },
  sidebar: { width: 240 },
  smartButtons: {},
  scratchWorkspaceId: SCRATCH_ID,
  workspaces: [scratchWorkspace()],
} as unknown as AppSnapshotWire;

const APPEARANCE = {} as unknown as AppAppearanceWire;

/** What this page does with a failure of its own: hand it to main. */
function Probe() {
  const { dispatch } = useShellPage();
  return (
    <button
      type="button"
      onClick={() => {
        void dispatch({ type: "resize_sidebar", width: 300 });
      }}
    >
      Act
    </button>
  );
}

function mount() {
  const raised: AppErrorWire[] = [];
  const client = fakeOf<ShellPageBridge>("ShellPageBridge", {
    dispatch: vi.fn(async () => ({ kind: "updated", snapshot: SNAPSHOT })),
    onSnapshot: stands(SNAPSHOT),
    onTheme: () => () => undefined,
    onAppearance: stands(APPEARANCE),
    onWindowTitle: () => () => undefined,
    chooseWorkspaceFolder: async () => undefined,
    openModal: async () => "",
    raiseFailure: (error: AppErrorWire) => {
      raised.push(error);
    },
  });
  // The bridge is what a page has, so the fake is installed the way the
  // preload installs the real one.
  window.devhub = client;
  render(
    <ShellPageProvider>
      <Probe />
    </ShellPageProvider>,
  );
  return { client, raised };
}

describe("a failure that began on this page", () => {
  afterEach(cleanup);

  it("goes to main, which decides where it is drawn", async () => {
    const { client, raised } = mount();
    (
      client as unknown as { dispatch: ReturnType<typeof vi.fn> }
    ).dispatch.mockRejectedValueOnce(
      new Error("the worktree could not be removed"),
    );

    await act(async () => {
      screen.getByText("Act").click();
    });

    expect(raised).toHaveLength(1);
    expect(raised[0].detail ?? raised[0].summary).toContain(
      "the worktree could not be removed",
    );
    // Not drawn from here: main publishes it to the page that draws failures,
    // and that page draws it when it arrives — one lifetime rule, one site.
    expect(document.querySelector(".toast-stack")).toBeNull();
  });
});
