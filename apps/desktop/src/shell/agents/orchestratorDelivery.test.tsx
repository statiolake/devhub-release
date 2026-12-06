// @vitest-environment jsdom

/**
 * The mode control (full · saving · off), and its hover card: why the mode
 * is as it is (saving by itself, the nightly switch). Nothing waits to be
 * delivered, so there is no delivery to show and no pending count.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshot } from "../../ipc/appShell";
import { EMPTY_BOARD, type OrchestratorBoardWire } from "../../ipc/contract";
import { AgentsValueProvider, type AgentsValue } from "./AgentsContext";
import { clockTime, GITHUB_CARD_LINGER_MS } from "./OrchestratorGitHub";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { forgetOrchestratorMemory } from "./orchestratorMemory";

const setOrchestratorMode = vi.fn(() => Promise.resolve());
window.devhub = {
  openLink: vi.fn(() => Promise.resolve()),
  setOrchestratorMode,
  conversation: { resolvePaths: () => Promise.resolve([]) },
} as unknown as typeof window.devhub;

afterEach(() => {
  cleanup();
  forgetOrchestratorMemory();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function mount(board: Partial<OrchestratorBoardWire>) {
  render(
    <AgentsValueProvider
      value={
        {
          board: { ...EMPTY_BOARD, orchestratorAgentId: "orch", ...board },
          dispatch: vi.fn().mockResolvedValue(undefined),
          reportFailure: vi.fn(),
        } as unknown as AgentsValue
      }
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
          } as unknown as AppSnapshot
        }
      />
    </AgentsValueProvider>,
  );
}

function events(): HTMLElement {
  return screen.getByRole("radiogroup", { name: "Orchestrator mode" });
}

function card(): HTMLElement {
  fireEvent.mouseEnter(events().parentElement!);
  return screen.getByRole("dialog", { name: "Orchestrator mode" });
}

describe("the mode control's card", () => {
  it("has no delivery to show and no pending count, in every mode: there is no queue", () => {
    for (const mode of ["full", "saving", "off"] as const) {
      mount({ mode, paused: mode === "off" });
      fireEvent.mouseEnter(events().parentElement!);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(/pending/u)).toBeNull();
      expect(screen.queryByText(/Next delivery/u)).toBeNull();
      cleanup();
    }
  });

  it("closes a moment after the pointer leaves, and chooses a mode", () => {
    vi.useFakeTimers();
    mount({ mode: "full", autoOff: { nextAt: Date.now() + 60_000 } });
    card();
    fireEvent.mouseLeave(events().parentElement!);
    act(() => {
      vi.advanceTimersByTime(GITHUB_CARD_LINGER_MS);
    });
    expect(
      screen.queryByRole("dialog", { name: "Orchestrator mode" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Saving" }));
    expect(setOrchestratorMode).toHaveBeenCalledWith("saving");
  });
});

describe("the mode control", () => {
  it("shows the three modes, the current one checked; off when the board says nothing", () => {
    mount({});
    const radios = screen.getAllByRole("radio");
    expect(radios.map((one) => one.textContent)).toEqual([
      "Full",
      "Saving",
      "Off",
    ]);
    expect(screen.getByRole("radio", { name: "Off" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    cleanup();
    mount({ mode: "full" });
    expect(screen.getByRole("radio", { name: "Full" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("is one tab stop the arrows move, choosing as they go: nothing mouse-only", () => {
    mount({ mode: "full" });
    const full = screen.getByRole("radio", { name: "Full" });
    expect(full).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "Off" })).toHaveAttribute(
      "tabindex",
      "-1",
    );
    fireEvent.keyDown(full, { key: "ArrowRight" });
    expect(setOrchestratorMode).toHaveBeenLastCalledWith("saving");
    fireEvent.keyDown(full, { key: "ArrowLeft" });
    expect(setOrchestratorMode).toHaveBeenLastCalledWith("off");
    fireEvent.keyDown(full, { key: "End" });
    expect(setOrchestratorMode).toHaveBeenLastCalledWith("off");
  });

  it("says, quietly, when saving came by itself, and why in the card", () => {
    const resetsAt = Date.UTC(2026, 10, 5, 8, 0, 0);
    mount({
      mode: "saving",
      autoSaving: {
        cli: "claude",
        window: "5-hour",
        usedPercent: 82.4,
        threshold: 80,
        resetsAt,
      },
    });
    expect(screen.getByText("auto")).toBeInTheDocument();
    expect(card()).toHaveTextContent(
      `Saving by itself: Claude 5-hour at 82% (80% or more). Back to full when it resets at ${clockTime(resetsAt)}.`,
    );
  });

  it("says beside the control when the nightly switch turned it off, and in the card when it next will", () => {
    const at = new Date(2026, 10, 17, 21, 0).getTime();
    mount({ mode: "off", autoOff: { at } });
    expect(screen.getByText(`${clockTime(at)} に自動で Off`)).toBeVisible();
    cleanup();
    mount({
      mode: "full",
      autoOff: { nextAt: at },
    });
    expect(screen.queryByText(/に自動で Off/u)).toBeNull();
    expect(card()).toHaveTextContent(
      `Off by itself at ${clockTime(at)} (auto_off)`,
    );
  });
});
