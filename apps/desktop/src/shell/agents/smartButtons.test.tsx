// @vitest-environment jsdom

/**
 * The Smart Buttons as a person meets them: which are on screen, where the box
 * stands over the composer, what pressing one does, and what dragging the
 * box does.
 *
 * Pressing one does not run git and does not talk to GitHub. It asks main to
 * say a sentence to the Agent, queued like every other (`runAgentAction`).
 */

import { lessMotion } from "../motion.testKit";
import { aWorkspaceId } from "../../model/ids.testKit";
import { drawnAt } from "../cssZoom.testKit";
import { agentRow, workspaceRow } from "../../ipc/appShell.testKit";
import type { WorkspaceRepository } from "../../model/workspaceRepository";
import { knownItem, pullState, aChecks } from "../../model/github.testKit";
import { readFileSync } from "node:fs";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentWire, AppSnapshotWire } from "../../ipc/appShell";
import type { AgentActionWire } from "../../ipc/agentActions";
import type { SmartButtonsSpot } from "../../model/smartButtons";
import { AgentPane } from "./AgentPane";
import { AgentsValueProvider, type AgentsValue } from "./AgentsContext";
import { easeOutCubic, springAtRest, springStep } from "./snapGlide";
import { SmartButtons } from "./SmartButtons";
import { motionMs } from "../motion";
import { shedMotion, wearMotion } from "../motion.testKit";
import { agentsValue } from "./agents.fixture";
import { holdingAll } from "../model/model.fixture";

// The pane mounts each running Agent's conversation or terminal, which wants a
// channel to main; what floats over it is what is under test here.
vi.mock("./ConversationPane", () => ({
  ConversationPane: () => <div className="conversation-composer-box" />,
}));
vi.mock("../terminal/TerminalSurface", () => ({
  TerminalSurface: () => <div data-testid="terminal" />,
}));

const ACTIONS: readonly AgentActionWire[] = [
  {
    id: "issue_assignment",
    displayName: "Issue に取り組む",
    trigger: "issue",
    button: false,
  },
  {
    id: "commit_changes",
    displayName: "変更をコミット",
    trigger: "commit",
    button: true,
  },
  {
    id: "commit_in_pieces",
    displayName: "Commit in pieces",
    trigger: "commit",
    button: false,
  },
  {
    id: "push_commits",
    displayName: "コミットをプッシュ",
    trigger: "push",
    button: true,
  },
  {
    id: "fix_ci",
    displayName: "Fix CI",
    trigger: "ci_failing",
    button: true,
  },
];

const DIRTY: WorkspaceRepository = {
  workspaceId: aWorkspaceId("w-1"),
  branch: "feature/128-tidy",
  defaultBranch: "main",
  dirty: true,
  ahead: 0,
  pullRequest: knownItem("https://github.com/example/widget/pull/42", {
    title: "Tidy",
    pull: pullState(),
  }),
};

function agent(over: Partial<AgentWire> = {}): AgentWire {
  return agentRow("a-1", aWorkspaceId("w-1"), {
    name: "Claude 1",
    ...over,
  });
}

/**
 * Where each element is, by class: the pane is 1000×600 at the origin, a
 * composer's box spans its lower part, and the box is 240×24 wherever it is drawn.
 */
const RECTS: Record<string, DOMRect> = {
  "agent-pane": rect(0, 0, 1000, 600),
  "conversation-composer-box": rect(100, 480, 900, 580),
  "smart-buttons": rect(0, 0, 240, 24),
};

function rect(left: number, top: number, right: number, bottom: number) {
  const box = {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
  };
  // As a DOMRect's: its toJSON holds its values.
  return { ...box, toJSON: () => box } as DOMRect;
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const known = [...this.classList].find((name) => name in RECTS);
      return known === undefined ? rect(0, 0, 0, 0) : (RECTS[known] as DOMRect);
    },
  );
  // jsdom has neither pointer capture nor pointer events: one is a mouse
  // event with a pointer's id.
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  globalThis.PointerEvent ??= class extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  } as unknown as typeof PointerEvent;
});

afterEach(() => {
  cleanup();
  shedMotion();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount({
  over = {},
  repository = DIRTY,
  stored,
  actions = ACTIONS,
  standing = false,
}: {
  /** Whether a panel (a goal, a loop) stands on the composer. */
  standing?: boolean;
  actions?: readonly AgentActionWire[];
  over?: Partial<AgentWire>;
  repository?: WorkspaceRepository;
  stored?: SmartButtonsSpot;
} = {}) {
  const runAgentAction = vi.fn(() => Promise.resolve({}));
  const dispatch = vi.fn(() => Promise.resolve(undefined));
  const value = agentsValue({
    repositoryStatus: { workspaces: [repository] },
    agentActions: actions,
    runAgentAction,
    dispatch,
    reportFailure: vi.fn(),
  });
  const shown = agent(over);
  render(
    <AgentsValueProvider value={value}>
      <div className="agent-pane">
        <div data-surface-key="agent:a-1" className="conversation-dock">
          {standing ? <div className="conversation-standings" /> : null}
          <div className="conversation-composer-box" />
        </div>
        <SmartButtons agent={shown} stored={stored} />
      </div>
    </AgentsValueProvider>,
  );
  return { runAgentAction, dispatch };
}

function box(): HTMLElement {
  return screen.getByRole("toolbar", { name: "Smart Buttons" });
}

/** The box while it waits, out of sight and so out of the a11y tree. */
function hiddenBox(): HTMLElement {
  const found = document.querySelector<HTMLElement>(".smart-buttons");
  if (!found) throw new Error("no Smart Buttons box");
  return found;
}

/** The Smart Buttons on screen, without their switches or the header. */
function labels(): string[] {
  return [...document.querySelectorAll(".smart-button")].map(
    (button) => button.textContent ?? "",
  );
}

describe("which Smart Buttons are drawn", () => {
  it("draws the configured wording for every condition that holds", () => {
    mount();
    expect(labels()).toEqual(["変更をコミット"]);
  });

  it("leaves out an action whose button is off, and the Issue flow's", () => {
    // `commit_in_pieces` is under a trigger that holds, and still not drawn.
    mount({
      repository: {
        ...DIRTY,
        ahead: 2,
        pullRequest: {
          ...DIRTY.pullRequest!,
          pull: {
            conversations: { unresolved: 0, uncounted: 0 },
            checks: aChecks({ state: "failing", total: 2, failing: 1 }),
          },
        },
      },
    });
    expect(labels()).toEqual([
      "変更をコミット",
      "コミットをプッシュ",
      "Fix CI",
    ]);
  });

  it("draws no button while the Agent is not at its prompt, only the bare Auto bolt", () => {
    for (const status of ["working", "waiting", "unknown"]) {
      mount({
        over: {
          drawn: { status: status, unread: undefined },
        } as Partial<AgentWire>,
      });
      expect(labels()).toEqual([]);
      expect(box()).toHaveAttribute("data-quiet");
      cleanup();
    }
  });

  it("draws the always button whenever the Agent is idle, and never as an Auto choice", () => {
    const ok: AgentActionWire = {
      id: "send_ok",
      displayName: "OK",
      trigger: "always",
      button: true,
    };
    const actions = [...ACTIONS, ok];
    mount({ actions, repository: { ...DIRTY, dirty: false } });
    expect(labels()).toEqual(["OK"]);
    cleanup();
    mount({ actions, repository: DIRTY });
    expect(labels()).toEqual(["変更をコミット", "OK"]);
    cleanup();
    mount({
      actions,
      over: {
        drawn: { status: "working", unread: undefined },
      } as Partial<AgentWire>,
    });
    expect(labels()).toEqual([]);
  });

  it("draws no button when no condition holds", () => {
    mount({ repository: { ...DIRTY, dirty: false } });
    expect(labels()).toEqual([]);
    expect(box()).toHaveAttribute("data-quiet");
  });

  it("draws nothing at all when no action may be automatic and none is offered", () => {
    const runAgentAction = vi.fn();
    render(
      <AgentsValueProvider
        value={agentsValue({
          repositoryStatus: { workspaces: [DIRTY] },
          agentActions: ACTIONS.filter((action) => action.trigger === "issue"),
          runAgentAction,
          dispatch: vi.fn(),
          reportFailure: vi.fn(),
        })}
      >
        <div className="agent-pane">
          <div className="conversation-composer-box" />
          <SmartButtons agent={agent()} stored={undefined} />
        </div>
      </AgentsValueProvider>,
    );
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("queues the action rather than running anything", () => {
    const { runAgentAction } = mount();
    fireEvent.click(screen.getByRole("button", { name: "変更をコミット" }));
    expect(runAgentAction).toHaveBeenCalledWith("a-1", "commit_changes");
  });
});

describe("a GUI Agent on screen with no composer under it", () => {
  // The Agent the page has on screen need not have a pane: the pool draws
  // only open Agents, so one that is being closed or is in a Workspace
  // that is not available is "on screen" with nothing drawn for it. This once
  // threw, and the page boundary drew "DevHub could not finish what it was doing."
  // over the whole Agents page.
  const value = () =>
    agentsValue({
      repositoryStatus: { workspaces: [DIRTY] },
      agentActions: ACTIONS,
      runAgentAction: vi.fn(() => Promise.resolve({})),
      dispatch: vi.fn(() => Promise.resolve(undefined)),
      reportFailure: vi.fn(),
    });
  function shell(withComposer: boolean, context: AgentsValue) {
    return (
      <AgentsValueProvider value={context}>
        <div className="agent-pane">
          <div data-surface-key="agent:a-1">
            {withComposer ? (
              <div className="conversation-composer-box" />
            ) : null}
          </div>
          <SmartButtons agent={agent()} stored={undefined} />
        </div>
      </AgentsValueProvider>
    );
  }

  it("does not throw, and keeps the box out of sight", () => {
    expect(() => render(shell(false, value()))).not.toThrow();
    expect(hiddenBox()).toHaveAttribute("data-waiting");
    expect(hiddenBox().style.visibility).toBe("hidden");
  });

  it("stands on the composer once it appears", async () => {
    const context = value();
    const { rerender } = render(shell(false, context));
    await act(async () => {
      rerender(shell(true, context));
      await Promise.resolve();
    });
    expect(box()).not.toHaveAttribute("data-waiting");
    expect(box().style.visibility).toBe("");
    expect(box().style.bottom).toBe("128px");
    expect(box().style.right).toBe("116px");
  });

  it("does not take down an Agents page whose Agent on screen is being closed", () => {
    const snapshot = {
      smartButtons: {},
      workspaces: [
        workspaceRow("w-1", "example", {
          agents: [agent({ close: { kind: "running" } })],
        }),
      ],
    } as unknown as AppSnapshotWire;
    expect(() =>
      render(
        <AgentsValueProvider value={value()}>
          <AgentPane
            holds={holdingAll(snapshot)}
            activeKey="agent:a-1"
            presentation="gui"
          />
        </AgentsValueProvider>,
      ),
    ).not.toThrow();
    expect(hiddenBox()).toHaveAttribute("data-waiting");
  });
});

describe("where the box stands", () => {
  it("stands on a GUI Agent's composer, touching it, inset past its corner", () => {
    mount();
    // The composer's top is 120px above the pane's bottom; its right edge is
    // 100px in from the pane's, and the box 16px further in.
    expect(box().style.bottom).toBe("128px");
    expect(box().style.right).toBe("116px");
  });

  it("stands there when the actions arrive after the page, as at a start", () => {
    const shown = agent({ drawn: { status: "waiting", unread: undefined } });
    const page = (actions: readonly AgentActionWire[]) => (
      <AgentsValueProvider
        value={agentsValue({
          repositoryStatus: { workspaces: [DIRTY] },
          agentActions: actions,
          runAgentAction: vi.fn(() => Promise.resolve({})),
          dispatch: vi.fn(() => Promise.resolve(undefined)),
          reportFailure: vi.fn(),
        })}
      >
        <div className="agent-pane">
          <div data-surface-key="agent:a-1">
            <div className="conversation-composer-box" />
          </div>
          <SmartButtons agent={shown} stored={undefined} />
        </div>
      </AgentsValueProvider>
    );
    const { rerender } = render(page([]));
    rerender(page(ACTIONS));
    expect(box().style.bottom).toBe("128px");
    expect(box().style.right).toBe("116px");
  });

  it("floats over the GUI transcript: the transcript keeps no room for it", () => {
    mount();
    const surface = document.querySelector<HTMLElement>(
      '[data-surface-key="agent:a-1"]',
    )!;
    // The person asked for the buttons to float: a reserve under the last
    // line was a gap at the foot of every conversation.
    expect(surface.style.getPropertyValue("--smart-buttons-reserve")).toBe("");
    expect(surface.getAttribute("style") ?? "").not.toContain("reserve");
  });

  it("stands where it was dragged, clamped to the pane as it is now", () => {
    mount({ stored: { right: 300, bottom: 200 } });
    expect(box()).toHaveAttribute("data-placed", "moved");
    expect(box().style.right).toBe("300px");
    expect(box().style.bottom).toBe("200px");
    cleanup();
    // Remembered from a larger window: drawn inside this one.
    mount({ stored: { right: 5000, bottom: 5000 } });
    expect(box().style.right).toBe("760px");
    expect(box().style.bottom).toBe("576px");
  });
});

describe("in a pane drawn larger (CSS zoom)", () => {
  let undo: () => void;
  const as = { ...RECTS };
  beforeEach(() => {
    undo = drawnAt(2);
    for (const [name, one] of Object.entries(as))
      RECTS[name] = rect(
        one.left * 2,
        one.top * 2,
        one.right * 2,
        one.bottom * 2,
      );
  });
  afterEach(() => {
    undo();
    Object.assign(RECTS, as);
  });

  it("stands over the composer where it does at 100 %", () => {
    mount();
    expect(box().style.bottom).toBe("128px");
    expect(box().style.right).toBe("116px");
  });

  it("stays under the pointer that drags it", () => {
    mount({ stored: { right: 300, bottom: 300 } });
    const at = (clientX: number, clientY: number) => ({
      buttons: 1,
      clientX,
      clientY,
      pointerId: 1,
    });
    fireEvent.pointerDown(box(), { button: 0, ...at(1000, 600) });
    fireEvent.pointerMove(box(), at(900, 500));
    expect(box().style.right).toBe("350px");
    expect(box().style.bottom).toBe("350px");
  });
});

describe("dragging the box", () => {
  // There is no handle: the box is dragged by any part of it, the button
  // under the pointer included.
  const handle = () =>
    (box().querySelector(".smart-button") as HTMLElement | null) ?? box();

  it("has no handle of its own", () => {
    mount();
    expect(box().querySelector(".smart-buttons-handle")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Move the Smart Buttons" }),
    ).toBeNull();
  });

  it("is a click of the button under it when the press does not move past the threshold", () => {
    const { dispatch, runAgentAction } = mount();
    const button = screen.getByRole("button", { name: "変更をコミット" });
    fireEvent.pointerDown(button, {
      button: 0,
      clientX: 900,
      clientY: 580,
      pointerId: 1,
      isPrimary: true,
    });
    // A trackpad click drifts a pixel or three.
    fireEvent.pointerMove(button, {
      buttons: 1,
      clientX: 902,
      clientY: 582,
      pointerId: 1,
    });
    expect(box()).not.toHaveAttribute("data-dragging");
    fireEvent.pointerUp(button, { pointerId: 1 });
    fireEvent.click(button);
    expect(runAgentAction).toHaveBeenCalledWith("a-1", "commit_changes");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("presses from the keyboard as ever", () => {
    const { runAgentAction } = mount();
    // Enter and Space on a button are its click.
    fireEvent.click(screen.getByRole("button", { name: "変更をコミット" }));
    expect(runAgentAction).toHaveBeenCalledTimes(1);
  });

  it("remembers where it was dropped, and presses no button", () => {
    const { dispatch, runAgentAction } = mount();
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 900,
      clientY: 580,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle(), {
      buttons: 1,
      clientX: 700,
      clientY: 480,
      pointerId: 1,
    });
    expect(box()).toHaveAttribute("data-dragging");
    expect(box().style.right).toBe("316px");
    expect(box().style.bottom).toBe("228px");
    fireEvent.pointerUp(handle(), { clientX: 700, clientY: 480, pointerId: 1 });
    // The click the drag ends in lands on the button it started on, and is
    // swallowed.
    fireEvent.click(handle());
    expect(dispatch).toHaveBeenCalledWith({
      type: "place_smart_buttons",
      spot: { right: 316, bottom: 228 },
    });
    expect(runAgentAction).not.toHaveBeenCalled();
  });

  it("never moves on a hover: a press it did not hear end is over", () => {
    const { dispatch, runAgentAction } = mount();
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 900,
      clientY: 580,
      pointerId: 1,
    });
    // The release went to another view; the pointer now only hovers.
    fireEvent.pointerMove(handle(), {
      buttons: 0,
      clientX: 700,
      clientY: 480,
      pointerId: 1,
    });
    expect(box()).not.toHaveAttribute("data-dragging");
    fireEvent.pointerMove(handle(), {
      buttons: 0,
      clientX: 600,
      clientY: 400,
      pointerId: 1,
    });
    expect(box()).not.toHaveAttribute("data-dragging");
    expect(dispatch).not.toHaveBeenCalled();
    expect(runAgentAction).not.toHaveBeenCalled();
  });

  it("never moves for a pointer that only hovers, whatever buttons it reports", () => {
    const { dispatch } = mount();
    const before = [box().style.right, box().style.bottom];
    // No press began on the box: a move is a hover, even one that says a
    // button is down (a press that began somewhere else).
    for (const [x, y] of [
      [880, 570],
      [800, 520],
      [700, 480],
    ]) {
      fireEvent.pointerMove(handle(), {
        buttons: 1,
        clientX: x,
        clientY: y,
        pointerId: 1,
      });
    }
    expect(box()).not.toHaveAttribute("data-dragging");
    expect([box().style.right, box().style.bottom]).toEqual(before);
    expect(dispatch).not.toHaveBeenCalled();
  });

  for (const [how, end] of [
    [
      "released somewhere else in the page",
      () => fireEvent.pointerUp(document.body, { pointerId: 1 }),
    ],
    [
      "a context menu taking the pointer",
      () => fireEvent.contextMenu(document.body),
    ],
    [
      "its capture lost",
      () => fireEvent.lostPointerCapture(box(), { pointerId: 1 }),
    ],
  ] as const) {
    it(`ends a press on ${how}, so a later hover never carries the box`, () => {
      const { dispatch, runAgentAction } = mount();
      const before = [box().style.right, box().style.bottom];
      fireEvent.pointerDown(handle(), {
        button: 0,
        clientX: 900,
        clientY: 580,
        pointerId: 1,
      });
      act(() => {
        end();
      });
      // Even with the button reported held, as a page that never saw the
      // release may report it.
      fireEvent.pointerMove(handle(), {
        buttons: 1,
        clientX: 700,
        clientY: 480,
        pointerId: 1,
      });
      expect(box()).not.toHaveAttribute("data-dragging");
      expect([box().style.right, box().style.bottom]).toEqual(before);
      expect(dispatch).not.toHaveBeenCalled();
      expect(runAgentAction).not.toHaveBeenCalled();
    });
  }

  it("goes on through the page losing the focus with the button held", () => {
    const { dispatch } = mount();
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 900,
      clientY: 580,
      pointerId: 1,
    });
    // A browser's page beside it had the keys, and has them again.
    fireEvent.blur(window);
    fireEvent.pointerMove(handle(), {
      buttons: 1,
      clientX: 700,
      clientY: 480,
      pointerId: 1,
    });
    expect(box()).toHaveAttribute("data-dragging");
    fireEvent.pointerUp(handle(), { clientX: 700, clientY: 480, pointerId: 1 });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("stays where it was dropped until main answers, whatever the pointer does meanwhile", () => {
    const { dispatch } = mount();
    // Main has not answered yet.
    dispatch.mockImplementation(() => new Promise(() => undefined));
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 900,
      clientY: 580,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle(), {
      buttons: 1,
      clientX: 700,
      clientY: 480,
      pointerId: 1,
    });
    fireEvent.pointerUp(handle(), { clientX: 700, clientY: 480, pointerId: 1 });
    const dropped = [box().style.right, box().style.bottom];
    expect(dropped).toEqual(["316px", "228px"]);
    for (const buttons of [0, 1]) {
      fireEvent.pointerMove(handle(), {
        buttons,
        clientX: 500,
        clientY: 300,
        pointerId: 1,
      });
    }
    expect([box().style.right, box().style.bottom]).toEqual(dropped);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("stops the box at the pane's edges", () => {
    const { dispatch } = mount();
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 500,
      clientY: 500,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle(), {
      buttons: 1,
      clientX: -4000,
      clientY: -4000,
      pointerId: 1,
    });
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    expect(dispatch).toHaveBeenCalledWith({
      type: "place_smart_buttons",
      spot: { right: 760, bottom: 576 },
    });
  });

  it("follows a flick that has left it before its first move, and leaves the click its button's", () => {
    mount();
    const taken = vi.spyOn(Element.prototype, "setPointerCapture");
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 900,
      clientY: 580,
      pointerId: 1,
    });
    expect(taken.mock.instances).toEqual([handle()]);
    fireEvent.pointerMove(document.body, {
      buttons: 1,
      clientX: 400,
      clientY: 200,
      pointerId: 1,
    });
    expect(box()).toHaveAttribute("data-dragging");
    fireEvent.pointerUp(document.body, { pointerId: 1 });
  });

  it("remembers nothing for a press that did not move", () => {
    const { dispatch } = mount();
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 900,
      clientY: 580,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle(), {
      buttons: 1,
      clientX: 901,
      clientY: 581,
      pointerId: 1,
    });
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("goes back to its default spot on a double-click of its own ground, not of a button", () => {
    const { dispatch } = mount({
      stored: { right: 300, bottom: 200 },
    });
    fireEvent.doubleClick(handle());
    expect(dispatch).not.toHaveBeenCalled();
    fireEvent.doubleClick(box());
    expect(dispatch).toHaveBeenCalledWith({
      type: "place_smart_buttons",
    });
  });

  it("snaps to the composer's top edge and is remembered anchored", () => {
    const { dispatch } = mount();
    // From the default spot (right 116, bottom 120) up 10px and left 84px:
    // still within the snap of the composer's top, so it stays on it.
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 800,
      clientY: 470,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle(), {
      buttons: 1,
      clientX: 716,
      clientY: 460,
      pointerId: 1,
    });
    expect(box()).toHaveAttribute("data-anchored", "top");
    expect(box().style.bottom).toBe("128px");
    expect(box().style.right).toBe("200px");
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    expect(dispatch).toHaveBeenCalledWith({
      type: "place_smart_buttons",
      spot: { anchored: "top", along: 100 },
    });
  });

  it("glides onto the edge and springs back off it, on its transform alone, and tracks the pointer exactly otherwise", () => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });
    wearMotion("--motion-base");
    try {
      mount();
      const move = (x: number, y: number) =>
        act(() => {
          fireEvent.pointerMove(handle(), {
            buttons: 1,
            clientX: x,
            clientY: y,
            pointerId: 1,
          });
        });
      fireEvent.pointerDown(handle(), {
        button: 0,
        clientX: 800,
        clientY: 470,
        pointerId: 1,
      });
      move(716, 460);
      // Picked up already on the edge: nothing jumped, nothing glides.
      expect(box()).toHaveAttribute("data-anchored", "top");
      expect(box()).not.toHaveAttribute("data-snapping");
      expect(box().style.transform).toBe("");

      // Pulled off: its place is under the pointer at once, and it is drawn
      // back where it was, to spring after it.
      move(400, 300);
      expect(box()).not.toHaveAttribute("data-anchored");
      expect(box()).toHaveAttribute("data-snapping", "out");
      expect(box().style.right).toBe("516px");
      expect(box().style.transform).toMatch(/^translate\(/);
      // Freely carried meanwhile, its place still follows every move.
      move(390, 300);
      expect(box().style.right).toBe("526px");
      expect(box()).toHaveAttribute("data-snapping", "out");
      act(() => vi.advanceTimersByTime(1_000));
      expect(box()).not.toHaveAttribute("data-snapping");
      expect(box().style.transform).toBe("");

      // Brought back within range: on the edge, gliding there.
      move(716, 460);
      expect(box()).toHaveAttribute("data-anchored", "top");
      expect(box()).toHaveAttribute("data-snapping", "in");
      expect(box().style.transform).toMatch(/^translate\(/);
      act(() => vi.advanceTimersByTime(motionMs("--motion-base") + 50));
      expect(box()).not.toHaveAttribute("data-snapping");
      expect(box().style.transform).toBe("");
      fireEvent.pointerUp(handle(), { pointerId: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not glide under Reduce Motion: the box is where its place says, at once", () => {
    lessMotion();
    wearMotion();
    mount();
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 800,
      clientY: 470,
      pointerId: 1,
    });
    for (const [x, y] of [
      [716, 460],
      [400, 300],
      [716, 460],
    ] as const) {
      act(() => {
        fireEvent.pointerMove(handle(), {
          buttons: 1,
          clientX: x,
          clientY: y,
          pointerId: 1,
        });
      });
      expect(box()).not.toHaveAttribute("data-snapping");
      expect(box().style.transform).toBe("");
    }
    fireEvent.pointerUp(handle(), { pointerId: 1 });
  });

  it("springs off the edge with a little overshoot, and glides onto it without any", () => {
    let offset = { x: 100, y: 0 };
    let velocity = { x: 0, y: 0 };
    let least = Infinity;
    let steps = 0;
    while (!springAtRest(offset, velocity) && steps < 200) {
      ({ offset, velocity } = springStep(offset, velocity, 1 / 60));
      least = Math.min(least, offset.x);
      steps += 1;
    }
    // Past its place by a little, then at rest within half a second.
    expect(least).toBeLessThan(-3);
    expect(least).toBeGreaterThan(-25);
    expect(steps).toBeLessThan(30);
    const glide = [0, 0.25, 0.5, 0.75, 1].map(easeOutCubic);
    expect(glide[0]).toBe(0);
    expect(glide[4]).toBe(1);
    // Decelerating, and never past the edge.
    expect(glide[1]! - glide[0]!).toBeGreaterThan(glide[4]! - glide[3]!);
    expect(Math.max(...glide)).toBe(1);
  });

  it("glides only when a drag enters or leaves a snap, not while following", () => {
    mount();
    const move = (x: number, y: number) =>
      act(() => {
        fireEvent.pointerMove(handle(), {
          buttons: 1,
          clientX: x,
          clientY: y,
          pointerId: 1,
        });
      });
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 800,
      clientY: 470,
      pointerId: 1,
    });
    move(716, 460);
    expect(box()).toHaveAttribute("data-anchored", "top");
    expect(box()).not.toHaveAttribute("data-snapping");
    move(400, 300);
    expect(box()).not.toHaveAttribute("data-anchored");
    expect(box()).toHaveAttribute("data-snapping", "out");
    // Carried on freely: no new glide, the place follows the pointer.
    move(380, 300);
    expect(box().style.right).toBe("536px");
    fireEvent.pointerUp(handle(), { pointerId: 1 });
  });

  it("forgets a drop back on the default spot rather than storing a copy", () => {
    const { dispatch } = mount({
      stored: { right: 300, bottom: 200 },
    });
    fireEvent.pointerDown(handle(), {
      button: 0,
      clientX: 500,
      clientY: 400,
      pointerId: 1,
    });
    // To right 116, bottom 125: 5px above the default, so it snaps there.
    fireEvent.pointerMove(handle(), {
      buttons: 1,
      clientX: 684,
      clientY: 475,
      pointerId: 1,
    });
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    expect(dispatch).toHaveBeenCalledWith({
      type: "place_smart_buttons",
    });
  });

  it("moves with ⌥ and the arrow keys from anything in it, and ⌥Home puts it back", () => {
    const { dispatch } = mount({ stored: { right: 300, bottom: 200 } });
    const grip = screen.getByRole("button", { name: "変更をコミット" });
    // A plain arrow is the toolbar's, not a move.
    fireEvent.keyDown(grip, { key: "ArrowUp" });
    expect(dispatch).not.toHaveBeenCalled();
    fireEvent.keyDown(grip, { key: "ArrowUp", altKey: true });
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "place_smart_buttons",
      spot: { right: 300, bottom: 208 },
    });
    fireEvent.keyDown(grip, { key: "Home", altKey: true });
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "place_smart_buttons",
    });
  });
});

describe("anchored to the composer", () => {
  it("rides on the composer as it grows", () => {
    mount({
      stored: { anchored: "top", along: 40 },
    });
    expect(box()).toHaveAttribute("data-anchored", "top");
    expect(box().style.right).toBe("140px");
    expect(box().style.bottom).toBe("128px");
    cleanup();
    // A taller prompt: the composer's top is 60px higher.
    RECTS["conversation-composer-box"] = rect(100, 420, 900, 580);
    try {
      mount({
        stored: { anchored: "top", along: 40 },
      });
      expect(box().style.bottom).toBe("188px");
    } finally {
      RECTS["conversation-composer-box"] = rect(100, 480, 900, 580);
    }
  });

  it("stands on the panels over the composer, not over their words", () => {
    RECTS["conversation-standings"] = rect(100, 420, 900, 480);
    try {
      mount({ stored: { anchored: "top", along: 40 }, standing: true });
      expect(box().style.bottom).toBe("188px");
      expect(box().style.right).toBe("140px");
    } finally {
      delete RECTS["conversation-standings"];
    }
  });

  it("has as much room kept over the composer as it is tall, and none where the person put it elsewhere", () => {
    const room = () =>
      document
        .querySelector<HTMLElement>(".agent-pane")!
        .style.getPropertyValue("--smart-buttons-room");
    mount();
    expect(room()).toBe(`${String(RECTS["smart-buttons"]!.height + 8)}px`);
    cleanup();
    mount({ stored: { right: 40, bottom: 300 } });
    expect(room()).toBe("0px");
  });

  it("waits unseen while its composer is set aside", () => {
    const was = RECTS["conversation-composer-box"]!;
    RECTS["conversation-composer-box"] = rect(0, 0, 0, 0);
    try {
      mount({ stored: { anchored: "top", along: 40 } });
      expect(document.querySelector(".smart-buttons")).not.toBeVisible();
    } finally {
      RECTS["conversation-composer-box"] = was;
    }
  });

  it("follows the composer when what is drawn under it pushes it up", () => {
    // Something new under the composer (the Orchestrator's forks, say)
    // moves its box up without resizing it: what holds it is watched, so
    // the row follows it there.
    const observed: Element[] = [];
    const callbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          callbacks.push(callback);
        }
        observe(target: Element) {
          observed.push(target);
        }
        disconnect() {}
      },
    );
    mount({
      stored: { anchored: "top", along: 40 },
    });
    expect(box().style.bottom).toBe("128px");
    const surface = document.querySelector('[data-surface-key="agent:a-1"]');
    expect(observed).toContain(surface);
    RECTS["conversation-composer-box"] = rect(100, 440, 900, 540);
    try {
      act(() => {
        for (const callback of callbacks) {
          callback([], {} as ResizeObserver);
        }
      });
      expect(box().style.bottom).toBe("168px");
    } finally {
      RECTS["conversation-composer-box"] = rect(100, 480, 900, 580);
    }
  });

  it("reads a free offset stored before anchoring as the free place it was", () => {
    mount({ stored: { right: 300, bottom: 200 } });
    expect(box()).not.toHaveAttribute("data-anchored");
    expect(box().style.right).toBe("300px");
  });
});

/**
 * The box as the Agent pane draws it, beside everything else floating over
 * the pane — which is where the buttons were seen to come twice, three
 * times, once more for every drag: each drop is a new snapshot, and a new
 * snapshot is the pane drawn again.
 */
describe("the box in an Agent's pane", () => {
  function snapshotWith(stored: SmartButtonsSpot | undefined): AppSnapshotWire {
    return {
      smartButtons: stored === undefined ? {} : { gui: stored },
      workspaces: [
        workspaceRow("w-1", "example", {
          agents: [agent({ ordinal: 1 })],
        }),
      ],
    } as unknown as AppSnapshotWire;
  }

  it("stays one box with the same buttons however many times it is dragged", async () => {
    const value = agentsValue({
      repositoryStatus: { workspaces: [DIRTY] },
      agentActions: ACTIONS,
      runAgentAction: vi.fn(() => Promise.resolve({})),
      dispatch: vi.fn(() => Promise.resolve(undefined)),
      reportFailure: vi.fn(),
    });
    const pane = (stored: SmartButtonsSpot | undefined) => (
      <AgentsValueProvider value={value}>
        <AgentPane
          holds={holdingAll(snapshotWith(stored))}
          activeKey="agent:a-1"
          presentation="gui"
        />
      </AgentsValueProvider>
    );
    const { container, rerender } = render(pane(undefined));
    const drawn = () =>
      [...container.querySelectorAll(".smart-button")].map(
        (button) => button.textContent,
      );
    expect(drawn()).toEqual(["変更をコミット"]);

    for (const step of [1, 2, 3]) {
      const handle = box().querySelector(".smart-button") as HTMLElement;
      fireEvent.pointerDown(handle, {
        button: 0,
        clientX: 900,
        clientY: 580,
        pointerId: 1,
      });
      fireEvent.pointerMove(handle, {
        buttons: 1,
        clientX: 900 - 20 * step,
        clientY: 580,
        pointerId: 1,
      });
      fireEvent.pointerUp(handle, { pointerId: 1 });
      // Main's snapshot, with the offset the drop placed.
      await act(async () => {
        rerender(pane({ right: 12 + 20 * step, bottom: 12 }));
        await Promise.resolve();
      });
      expect(
        screen.getAllByRole("toolbar", { name: "Smart Buttons" }),
      ).toHaveLength(1);
      expect(drawn()).toEqual(["変更をコミット"]);
    }
  });
});

describe("the pane of a terminal", () => {
  it("has no Smart Buttons: the state of the person's own command is not known", () => {
    const snapshot = {
      smartButtons: {},
      workspaces: [
        workspaceRow("w-1", "example", {
          agents: [
            agent({
              profile: { id: "mine", kind: "custom", chosenModel: undefined },
              presentation: "tui",
              close: { kind: "idle" },
            } as unknown as Partial<AgentWire>),
          ],
        }),
      ],
    } as unknown as AppSnapshotWire;
    render(
      <AgentsValueProvider
        value={agentsValue({
          repositoryStatus: { workspaces: [DIRTY] },
          agentActions: ACTIONS,
          runAgentAction: vi.fn(),
          dispatch: vi.fn(),
          reportFailure: vi.fn(),
        })}
      >
        <AgentPane
          holds={holdingAll(snapshot)}
          activeKey="agent:a-1"
          presentation="tui"
        />
      </AgentsValueProvider>,
    );
    expect(screen.getByTestId("terminal")).toBeInTheDocument();
    expect(document.querySelector(".smart-buttons")).toBeNull();
  });
});

describe("automatic actions", () => {
  it("edges a button whose action is automatic, with no switch of its own", () => {
    const { runAgentAction } = mount({
      over: { automaticActions: ["commit_changes"] } as Partial<AgentWire>,
    });
    const button = screen.getByRole("button", { name: "変更をコミット" });
    expect(button.closest(".smart-button-line")).toHaveAttribute(
      "data-automatic",
    );
    expect(button).not.toHaveAttribute("aria-disabled");
    expect(
      screen.queryByRole("button", {
        name: "Send \u201cCommit the changes\u201d automatically",
      }),
    ).toBeNull();
    fireEvent.click(button);
    expect(runAgentAction).toHaveBeenCalledWith("a-1", "commit_changes");
  });

  it("leaves a button without the edge when its action is not automatic", () => {
    mount();
    expect(
      screen
        .getByRole("button", { name: "変更をコミット" })
        .closest(".smart-button-line"),
    ).not.toHaveAttribute("data-automatic");
  });

  it("draws an automatic action whose condition does not hold, edged and not pressable, in order", () => {
    const { runAgentAction } = mount({
      over: {
        automaticActions: ["fix_ci", "push_commits"],
      } as Partial<AgentWire>,
    });
    expect(labels()).toEqual([
      "変更をコミット",
      "コミットをプッシュ",
      "Fix CI",
    ]);
    const waiting = screen.getByRole("button", { name: "Fix CI" });
    expect(waiting).toHaveAttribute("aria-disabled", "true");
    expect(waiting).toHaveAttribute(
      "title",
      expect.stringContaining("条件が成り立つと"),
    );
    expect(waiting.closest(".smart-button-line")).toHaveAttribute(
      "data-automatic",
    );
    fireEvent.click(waiting);
    expect(runAgentAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "変更をコミット" }));
    expect(runAgentAction).toHaveBeenCalledWith("a-1", "commit_changes");
  });

  it("does not draw an action that is not automatic when its condition does not hold", () => {
    mount();
    expect(labels()).toEqual(["変更をコミット"]);
  });

  it("lists every action that may be automatic in the header, with when it fires", () => {
    const { dispatch } = mount();
    fireEvent.click(screen.getByRole("button", { name: "自動アクション" }));
    const menu = screen.getByRole("menu");
    const items = [...menu.querySelectorAll('[role="menuitemcheckbox"]')];
    // The Issue flow's is not one of them; commit, push and CI are — CI's
    // although its button is not on screen.
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual([
      "変更をコミット",
      "Commit in pieces",
      "コミットをプッシュ",
      "Fix CI",
    ]);
    expect(
      items.every((item) => item.getAttribute("aria-checked") === "false"),
    ).toBe(true);
    expect(
      screen.getByRole("menuitemcheckbox", { name: "Fix CI" }),
    ).toHaveTextContent("CI が失敗し始めたとき");
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Fix CI" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "set_automatic_action",
      agentId: "a-1",
      actionId: "fix_ci",
      automatic: true,
    });
    // From a press between its rows: the menu itself has the keys.
    menu.focus();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.getByRole("button", { name: "自動アクション" }),
    ).toHaveFocus();
  });

  it("counts what is automatic on the header's switch", () => {
    mount({
      over: {
        automaticActions: ["commit_changes", "fix_ci"],
      } as Partial<AgentWire>,
    });
    const auto = screen.getByRole("button", { name: "自動アクション" });
    expect(auto).toHaveAttribute("data-armed");
    expect(auto).toHaveTextContent("2");
    fireEvent.click(auto);
    expect(
      screen.getByRole("menuitemcheckbox", { name: "Fix CI" }),
    ).toHaveAttribute("aria-checked", "true");
  });
});

function tree(over: Partial<AgentWire>, bolt = 200) {
  RECTS["smart-buttons-automatic"] = rect(10, bolt, 34, bolt + 24);
  const value = agentsValue({
    repositoryStatus: { workspaces: [DIRTY] },
    agentActions: ACTIONS,
    runAgentAction: vi.fn(),
    dispatch: vi.fn(() => Promise.resolve(undefined)),
    reportFailure: vi.fn(),
  });
  const shown = agent(over);
  return (
    <AgentsValueProvider value={value}>
      <div className="agent-pane">
        <div data-surface-key="agent:a-1">
          <div className="conversation-composer-box" />
        </div>
        <SmartButtons agent={shown} stored={undefined} />
      </div>
    </AgentsValueProvider>
  );
}

describe("motion", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete RECTS["smart-buttons-automatic"];
  });

  it("keeps a button that left mounted, exiting, until the animation is over", () => {
    vi.useFakeTimers();
    wearMotion("--motion-exit");
    lessMotion(false);
    const { rerender } = render(tree({}));
    expect(labels()).toContain("変更をコミット");
    rerender(
      tree({
        drawn: { status: "working", unread: undefined },
      } as Partial<AgentWire>),
    );
    const line = screen
      .getByText("変更をコミット")
      .closest(".smart-button-line");
    expect(line).toHaveAttribute("data-exiting");
    act(() => {
      vi.advanceTimersByTime(motionMs("--motion-exit"));
    });
    expect(labels()).toEqual([]);
  });

  it("does not enter-animate buttons present on first render, only later arrivals", () => {
    lessMotion(false);
    const { rerender } = render(tree({}));
    const line = () =>
      screen.getByText("変更をコミット").closest(".smart-button-line");
    expect(line()).not.toHaveAttribute("data-entering");
    rerender(
      tree({
        drawn: { status: "working", unread: undefined },
      } as Partial<AgentWire>),
    );
    rerender(tree({}));
    expect(line()).toHaveAttribute("data-entering");
  });

  it("allows position transitions only briefly after a placement", () => {
    vi.useFakeTimers();
    wearMotion("--motion-slow");
    lessMotion(false);
    render(tree({}));
    const box = screen.getByRole("toolbar", { name: "Smart Buttons" });
    expect(box).not.toHaveAttribute("data-settling");
    fireEvent.keyDown(screen.getByTitle(/ドラッグで移動/), {
      key: "Home",
      altKey: true,
    });
    expect(box).toHaveAttribute("data-settling");
    act(() => {
      vi.advanceTimersByTime(motionMs("--motion-slow"));
    });
    expect(box).not.toHaveAttribute("data-settling");
  });

  it("keeps one for its fade under Reduce Motion too, where it shrinks by nothing", () => {
    vi.useFakeTimers();
    lessMotion();
    wearMotion();
    const { rerender } = render(tree({}));
    rerender(
      tree({
        drawn: { status: "working", unread: undefined },
      } as Partial<AgentWire>),
    );
    expect(
      screen.getByText("変更をコミット").closest(".smart-button-line"),
    ).toHaveAttribute("data-exiting");
    act(() => {
      vi.advanceTimersByTime(motionMs("--motion-exit"));
    });
    expect(labels()).toEqual([]);
    const css = readFileSync("src/shell/agents/smartButtons.css", "utf8");
    expect(css).toMatch(
      /@keyframes smart-button-exit \{[^}]*transform: scale\(calc\(1 - 0\.2 \* var\(--motion-travel\)\)\);/u,
    );
  });

  it("freezes the Auto panel where it is laid out over its button, not where its entrance has it, however the box moves", () => {
    lessMotion(false);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(-100);
    const { rerender } = render(tree({}, 200));
    fireEvent.click(screen.getByRole("button", { name: "自動アクション" }));
    expect(screen.getByRole("menu")).toHaveStyle({
      position: "fixed",
      left: "10px",
      top: "100px",
    });
    rerender(
      tree(
        {
          drawn: { status: "working", unread: undefined },
        } as Partial<AgentWire>,
        140,
      ),
    );
    expect(screen.getByRole("menu")).toHaveStyle({
      left: "10px",
      top: "100px",
    });
  });
});
