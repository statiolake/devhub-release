// @vitest-environment jsdom

/**
 * The Orchestrator with nothing to show is the one empty state
 * (`SurfaceState.tsx`).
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
import { EMPTY_BOARD } from "../../ipc/orchestratorBoard";
import { AgentsValueProvider } from "./AgentsContext";
import { agentsValue } from "./agents.fixture";
import { OrchestratorStart } from "./OrchestratorStart";
import { shellBridgeOf } from "../bridge.testKit.js";

let settle: (() => void) | undefined;
const runCommandLine = vi.fn(
  (_line: string) =>
    new Promise<null>((resolve) => {
      settle = () => {
        resolve(null);
      };
    }),
);
window.devhub = shellBridgeOf({ runCommandLine });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function start(from: { root?: string; model?: string }) {
  const board = { ...EMPTY_BOARD, start: from };
  render(
    <AgentsValueProvider value={agentsValue({ board })}>
      <OrchestratorStart board={board} />
    </AgentsValueProvider>,
  );
}

describe("the Orchestrator while it is not running", () => {
  it("says the folder and what it runs, and starts it once", async () => {
    start({ root: "~/orchestrator", model: "opus" });
    expect(screen.getByText("Orchestrator は停止中です")).toBeInTheDocument();
    expect(
      screen.getByText("~/orchestrator で Claude Code（opus）を動かします。"),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Orchestrator を開始" }),
    );
    expect(runCommandLine).toHaveBeenCalledExactlyOnceWith(
      "orchestrator_start",
    );
    // Busy: the spinner, its words and the keyboard as they were, no press.
    const busy = screen.getByRole("button", { name: "Orchestrator を開始" });
    expect(busy).toHaveAttribute("data-busy");
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(busy).toBeEnabled();
    fireEvent.click(busy);
    expect(runCommandLine).toHaveBeenCalledTimes(1);
    await act(async () => {
      settle?.();
      await Promise.resolve();
    });
    expect(
      screen.getByRole("button", { name: "Orchestrator を開始" }),
    ).not.toHaveAttribute("data-busy");
  });
});
