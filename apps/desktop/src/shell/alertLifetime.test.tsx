// @vitest-environment jsdom

/**
 * A failure that began on this page. How long it then stays on screen is
 * asserted in `toasts/toast.test.tsx`.
 */

import { bareSnapshot } from "./snapshot.fixture";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppError } from "../model/appError";
import { ShellPageProvider } from "./ShellPageContext";
import type { ShellPageBridge } from "../ipc/contract";
import { useShellPage } from "./ShellPageContext";
import { standing } from "../ipc/standing";
import { fakeOf } from "../model/fake.testKit";
import { anAppearance } from "../ipc/appShell.testKit";

const SNAPSHOT = bareSnapshot({ sidebar: { width: 240, collapsed: false } });

const APPEARANCE = anAppearance();

function Probe() {
  const { dispatch } = useShellPage();
  return (
    <button
      type="button"
      onClick={() => {
        void dispatch({ kind: "resize_sidebar", width: 300 });
      }}
    >
      Act
    </button>
  );
}

function mount() {
  const raised: AppError[] = [];
  const client = fakeOf<ShellPageBridge>("ShellPageBridge", {
    dispatch: vi.fn(async () => ({ kind: "updated", snapshot: SNAPSHOT })),
    onSnapshot: standing(SNAPSHOT),
    onTheme: () => () => undefined,
    onAppearance: standing(APPEARANCE),
    onWindowTitle: () => () => undefined,
    chooseWorkspaceFolder: async () => undefined,
    openModal: async () => "",
    raiseFailure: (error: AppError) => {
      raised.push(error);
    },
  });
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
    vi.mocked(client.dispatch).mockRejectedValueOnce(
      new Error("the worktree could not be removed"),
    );

    await act(async () => {
      screen.getByText("Act").click();
    });

    expect(raised).toHaveLength(1);
    expect(raised[0].detail ?? raised[0].summary).toContain(
      "the worktree could not be removed",
    );
    expect(document.querySelector(".toast-stack")).toBeNull();
  });
});
