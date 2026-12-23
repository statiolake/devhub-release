// @vitest-environment jsdom

/**
 * A Surface that is asking for something puts the keyboard on the answer.
 *
 * These panes are the one state in which DevHub's own DOM *is* the content
 * area, and so the one state in which the keyboard has somewhere in the page
 * to be. It had nowhere: `focusMainSurface` finds no Agent pane here and blurs
 * to `body`, from which Tab walks the whole Sidebar before it reaches the
 * button the pane exists to offer. So the panes that ask — Unavailable,
 * close-failed, and the whole-app error Surface — focus their primary
 * action. Only the keyboard's own pane does: one that fails beside someone
 * typing takes nothing from them.
 */

import { aWorkspaceId } from "../../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { WorkspaceWire } from "../../../ipc/appShell";
import { TYPING_QUIET_MS } from "../../../model/quiet";
import type { ChildIdentity } from "../../../model/windowLayout";
import {
  place,
  registerRegion,
  resetKeyboardForTests,
  FOCUS_SETTLE_MS,
} from "../../window/keyboard";
import { Empty, Failure } from "./SurfaceState";
import { Unavailable } from "./SurfaceViewport";

beforeAll(() => {
  // jsdom draws nothing: all of it stands for drawn.
  Element.prototype.checkVisibility ??= () => true;
});
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetKeyboardForTests();
});

/** The Surface has been there for a while, and nobody pressed a key. */
function quiet(): void {
  act(() => {
    vi.advanceTimersByTime(TYPING_QUIET_MS);
  });
}

const TERMINAL: ChildIdentity = {
  kind: "page",
  workspaceId: aWorkspaceId("w"),
  of: "terminal",
  page: "1",
  pane: "1",
};
const AGENT: ChildIdentity = { ...TERMINAL, of: "agent", page: "2", pane: "2" };

/** A pane of the window, registered for the keyboard as `Region` does. */
function Pane({
  identity,
  children,
}: {
  readonly identity: ChildIdentity;
  readonly children: ReactNode;
}) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => registerRegion(identity, element.current!), [identity]);
  return <div ref={element}>{children}</div>;
}

const FAILED = (
  <Failure
    summary="ターミナルが接続されていません。"
    actions={{ primary: { label: "再試行", run: vi.fn() } }}
  />
);

const RETRY_AND_MORE = {
  primary: { label: "再試行", run: vi.fn() },
  quiet: { label: "Locate…", run: vi.fn() },
} as const;

function unavailable(): WorkspaceWire {
  return {
    id: "workspace-1",
    label: "example",
    root: "/example",
    displayRoot: "/example",
    state: { kind: "unavailable", reason: "close_root_missing" },
    close: { kind: "idle" },
    agents: [],
  } as unknown as WorkspaceWire;
}

describe("a Surface with something to answer", () => {
  it("focuses the primary action, so Return is Retry", () => {
    render(
      <Unavailable
        workspace={unavailable()}
        actions={RETRY_AND_MORE}
        onClose={vi.fn()}
      />,
    );
    quiet();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "再試行" }),
    );
  });

  it("focuses the close a failed close offers", () => {
    render(
      <Unavailable
        workspace={
          {
            ...unavailable(),
            state: { kind: "available" },
            close: {
              kind: "failed",
              step: "editor",
              diagnostic: "close_editor_unresponsive",
            },
          } as unknown as WorkspaceWire
        }
        actions={undefined}
        onClose={vi.fn()}
      />,
    );
    quiet();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "ワークスペースを閉じる" }),
    );
  });

  it("does the same for an Empty pane, because it is the same question", () => {
    render(
      <Empty
        title="Nothing here"
        actions={{ primary: { label: "Make one", run: vi.fn() } }}
      />,
    );
    quiet();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Make one" }),
    );
  });

  it("takes the keyboard from nobody when there is nothing to recommend", () => {
    const before = document.activeElement;
    render(
      <Failure
        summary="Something went wrong."
        actions={{ quiet: { label: "Locate…", run: vi.fn() } }}
      />,
    );
    quiet();
    expect(document.activeElement).toBe(before);
  });

  it("takes it from nobody when the pane offers nothing at all", () => {
    const before = document.activeElement;
    render(<Failure summary="Something went wrong." />);
    quiet();
    expect(document.activeElement).toBe(before);
  });
});

describe("a Surface that fails in a pane of the window", () => {
  function Window({ failed }: { readonly failed: boolean }) {
    return (
      <>
        <Pane identity={AGENT}>
          <textarea aria-label="メッセージ" data-focus-home="" />
        </Pane>
        <Pane identity={TERMINAL}>
          <input aria-label="アドレス" />
          {failed ? FAILED : null}
        </Pane>
      </>
    );
  }

  it("takes nothing from someone typing in another pane, and has the keyboard when they come to it", () => {
    const view = render(<Window failed={false} />);
    place({ identity: AGENT, sequence: 1 });
    const composer = screen.getByRole("textbox", { name: "メッセージ" });
    expect(composer).toHaveFocus();
    view.rerender(<Window failed />);
    quiet();
    expect(composer).toHaveFocus();
    place({ identity: TERMINAL, sequence: 2 });
    expect(screen.getByRole("button", { name: "再試行" })).toHaveFocus();
  });

  it("takes nothing from someone typing in a field of its own pane", () => {
    const view = render(<Window failed={false} />);
    place({ identity: TERMINAL, sequence: 1 });
    const address = screen.getByRole("textbox", { name: "アドレス" });
    address.focus();
    view.rerender(<Window failed />);
    quiet();
    expect(address).toHaveFocus();
  });

  it("has the keyboard at once while it is still landing on a pane with nothing in it", () => {
    function Opened({ known }: { readonly known: boolean }) {
      return <Pane identity={TERMINAL}>{known ? FAILED : null}</Pane>;
    }
    const view = render(<Opened known={false} />);
    place({ identity: TERMINAL, sequence: 1 });
    view.rerender(<Opened known />);
    expect(screen.getByRole("button", { name: "再試行" })).toHaveFocus();
  });

  it("takes the keyboard placed on its pane, where nothing else has it", () => {
    const view = render(<Window failed={false} />);
    place({ identity: TERMINAL, sequence: 1 });
    // The keyboard landed there a while ago.
    act(() => {
      vi.advanceTimersByTime(FOCUS_SETTLE_MS);
    });
    view.rerender(<Window failed />);
    const retry = screen.getByRole("button", { name: "再試行" });
    // Not while keys come: they were meant for what it took the place of.
    act(() => {
      vi.advanceTimersByTime(TYPING_QUIET_MS - 1);
    });
    fireEvent.keyDown(document.body, { key: "a" });
    act(() => {
      vi.advanceTimersByTime(TYPING_QUIET_MS - 1);
    });
    expect(retry).not.toHaveFocus();
    quiet();
    expect(retry).toHaveFocus();
  });
});
