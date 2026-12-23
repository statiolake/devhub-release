// @vitest-environment jsdom

/**
 * The run mode in the window's status bar: the three modes side by side,
 * the one in force filled, one press to change it; why the mode is as it
 * is (saving by itself, the nightly switch) is the set's tooltip. Nothing
 * waits to be delivered, so there is no pending count.
 */

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
} from "../../ipc/orchestratorBoard";
import type { UsageLimitsWire } from "../../ipc/usageLimits";
import { AgentsValueProvider } from "./AgentsContext";
import { clockTime } from "../../model/clockTime";
import { StatusBar } from "../statusBar/StatusBar";
import { resetStatus, StatusPage } from "../statusBar/registry";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { agentsValue } from "./agents.fixture";

const runCommandLine = vi.fn(() => Promise.resolve(null));
window.devhub = {
  // No projection comes: what reads it (a key's name) has none.
  onSnapshot: () => () => undefined,
  saveDraft: () => Promise.resolve(true),
  onDraftElsewhere: () => () => undefined,
  onDraftPictures: () => () => undefined,
  getDraftPictures: () => Promise.resolve([]),
  addDraftPicture: () => Promise.resolve(null),
  dropDraftPicture: () => Promise.resolve(),
  openLink: vi.fn(() => Promise.resolve()),
  runCommandLine,
  conversation: { resolvePaths: () => Promise.resolve([]) },
} as unknown as typeof window.devhub;

// jsdom lays nothing out, so there is nothing for the board to watch its
// controls' width by.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

forgetOrchestratorMemory();
afterEach(() => {
  cleanup();
  forgetOrchestratorMemory();
  resetStatus();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function mount(
  board: Partial<OrchestratorBoardWire>,
  usageLimits: UsageLimitsWire = { clis: [] },
) {
  render(
    <StatusPage.Provider value="agents">
      <StatusBar
        rect={{ x: 0, y: 0, width: 800, height: 24 }}
        page="agents"
        back={() => {}}
      />
      <AgentsValueProvider
        value={agentsValue({
          board: { ...EMPTY_BOARD, orchestratorAgentId: "orch", ...board },
          usageLimits,
          dispatch: vi.fn().mockResolvedValue(undefined),
          reportFailure: vi.fn(),
        })}
      >
        <OrchestratorBoard
          snapshot={
            {
              workspaces: [
                {
                  id: "o",
                  label: "orchestrator",
                  root: "/o",
                  agents: [{ id: "orch" }],
                },
              ],
            } as unknown as AppSnapshotWire
          }
        />
      </AgentsValueProvider>
    </StatusPage.Provider>,
  );
}

function item(): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    '.status-bar [data-item="orchestrator.mode"]',
  );
  if (found === null) throw new Error("the status bar has no mode item");
  return found;
}

/** The mode in force: the one choice that is checked. */
function chosen(): HTMLElement {
  return within(item()).getByRole("radio", { checked: true });
}

describe("the run mode's status item", () => {
  it("is the three modes side by side, the one in force checked; off when the board says nothing", () => {
    mount({});
    expect(item()).toHaveAttribute("role", "radiogroup");
    expect(
      within(item())
        .getAllByRole("radio")
        .map((one) => one.textContent),
    ).toEqual(["Full", "Saving", "Off"]);
    expect(chosen()).toHaveTextContent(/^Off$/u);
    cleanup();
    resetStatus();
    mount({ mode: "full" });
    expect(chosen()).toHaveTextContent(/^Full$/u);
    expect(screen.queryByText(/pending/u)).toBeNull();
  });

  it("changes the mode with one press on another; a press on the one in force does nothing", () => {
    mount({ mode: "full" });
    fireEvent.click(chosen());
    expect(runCommandLine).not.toHaveBeenCalled();
    fireEvent.click(within(item()).getByRole("radio", { name: "Saving" }));
    expect(runCommandLine).toHaveBeenCalledExactlyOnceWith(
      "orchestrator_saving",
    );
  });

  it("says when saving came by itself, and why in its tooltip: how full the window is as the plan's limits say it now", () => {
    const resetsAt = Date.UTC(2026, 10, 5, 8, 0, 0);
    const board = {
      mode: "saving",
      autoSaving: { cli: "claude", window: "5-hour", threshold: 80, resetsAt },
    } as const;
    mount(board, {
      clis: [
        { cli: "codex", windows: [{ window: "5-hour", usedPercent: 7 }] },
        {
          cli: "claude",
          windows: [
            { window: "7-day", usedPercent: 12 },
            { window: "5-hour", usedPercent: 82.4 },
          ],
        },
      ],
    });
    expect(chosen()).toHaveTextContent(/^Saving（自動）$/u);
    expect(item().title).toContain(
      `自動で Saving: Claude の 5 時間枠が 82%（80% 以上）。${clockTime(resetsAt, Date.now())} のリセット時に Full に戻る。`,
    );
    cleanup();
    resetStatus();
    // The limits have not arrived yet.
    mount(board);
    expect(item().title).toContain(
      `自動で Saving: Claude の 5 時間枠が 80% 以上。${clockTime(resetsAt, Date.now())} のリセット時に Full に戻る。`,
    );
  });

  it("says in its tooltip when the nightly switch turned it off, and when it next will", () => {
    const at = new Date(2026, 10, 17, 21, 0).getTime();
    mount({ mode: "off", autoOff: { at } });
    expect(item().title).toContain(`${clockTime(at, Date.now())} に自動で Off`);
    cleanup();
    resetStatus();
    mount({ mode: "full", autoOff: { nextAt: at } });
    expect(item().title).toContain(
      `${clockTime(at, Date.now())} に自動で Off。`,
    );
  });
});
