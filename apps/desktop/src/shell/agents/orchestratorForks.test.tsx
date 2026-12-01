// @vitest-environment jsdom

/**
 * DevHub's forks of the orchestrator's session, under its composer: a line
 * that opens into one row per fork — its state, what it does, how long — a
 * working one opening its transcript, a done one its summary, a failed one
 * why and the way to hand it to the orchestrator.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrchestratorForkWire } from "../../ipc/contract";
import {
  ForkGroup,
  ForkPaneHeader,
  forkSentence,
  forkWords,
} from "./OrchestratorForks";

afterEach(cleanup);

const NOW = 1_700_000_000_000;

const working: OrchestratorForkWire = {
  key: "fork-1",
  agentId: "aaaa1111-0000-4000-8000-000000000001",
  label: "esc=12 の対応",
  state: "working",
  tasks: [7],
  queuedAt: NOW - 70_000,
  startedAt: NOW - 65_000,
  activity: "Bash: devhub --tell escalation show 12",
};
const queued: OrchestratorForkWire = {
  key: "fork-2",
  label: "task=7 [needs_action] の対応",
  state: "queued",
  tasks: [7],
  queuedAt: NOW - 5_000,
};
const done: OrchestratorForkWire = {
  key: "fork-0",
  label: "esc=11 の対応",
  state: "done",
  tasks: [3],
  queuedAt: NOW - 200_000,
  startedAt: NOW - 199_000,
  endedAt: NOW - 150_000,
  summary: "[リーダー] esc=11: task=3 の担当に承認を渡した",
};
const failed: OrchestratorForkWire = {
  key: "fork-3",
  agentId: "bbbb2222-0000-4000-8000-000000000002",
  label: "task=9 の依頼の対応",
  state: "failed",
  tasks: [9],
  queuedAt: NOW - 30_000,
  startedAt: NOW - 29_000,
  endedAt: NOW - 10_000,
  failure: "its agent failed",
  routed: false,
};

function draw(forks: readonly OrchestratorForkWire[]) {
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval"] });
  const openFork = vi.fn();
  const routeFork = vi.fn();
  render(<ForkGroup forks={forks} openFork={openFork} routeFork={routeFork} />);
  vi.useRealTimers();
  return { openFork, routeFork };
}

describe("the forks line", () => {
  it("is nothing with no forks", () => {
    const { container } = render(
      <ForkGroup
        forks={[]}
        openFork={() => undefined}
        routeFork={() => undefined}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("says how many work, wait and failed, each apart, and starts open", () => {
    expect(forkSentence([working, queued, done, failed])).toBe(
      "1 leader working · 1 queued · 1 failed",
    );
    expect(forkSentence([queued, { ...queued, key: "fork-9" }])).toBe(
      "0 leaders working · 2 queued",
    );
    expect(forkSentence([{ ...failed, routed: true }])).toBe(
      "0 leaders working",
    );
    draw([done, working, queued, failed]);
    const toggle = screen.getByRole("button", {
      name: /^Leaders: 1 leader working · 1 queued/u,
    });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("list", { name: "Leaders handling deliveries" }),
    ).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("draws each fork's state, what it does and how long it has run", () => {
    draw([working, queued]);
    const row = screen.getByRole("button", { name: /esc=12 の対応/u });
    expect(row).toHaveTextContent("⑂ esc=12 の対応");
    expect(row).toHaveTextContent("Bash: devhub --tell escalation show 12");
    expect(row).toHaveTextContent("1m 5s");
    expect(row.querySelector("[data-status]")).toHaveAttribute(
      "data-status",
      "running",
    );
    expect(screen.getByText("Queued")).toBeInTheDocument();
    expect(forkWords({ ...working, state: "starting" })).toBe("Starting");
    expect(forkWords({ ...working, activity: undefined })).toBe("Working");
  });

  it("opens a working fork's transcript, by click and by keyboard", () => {
    const { openFork } = draw([working]);
    const row = screen.getByRole("button", { name: /esc=12 の対応/u });
    row.focus();
    expect(row).toHaveFocus();
    fireEvent.click(row);
    expect(openFork).toHaveBeenCalledWith(working.agentId);
  });

  it("opens a done fork into its summary", () => {
    draw([done]);
    const row = screen.getByRole("button", { name: /esc=11 の対応/u });
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(row.querySelector("[data-status]")).toHaveAttribute(
      "data-status",
      "succeeded",
    );
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(done.summary!)).toBeInTheDocument();
  });

  it("shows a failed fork with why, and hands its delivery to the orchestrator on request", () => {
    const { routeFork, openFork } = draw([failed]);
    expect(screen.getByText("Failed: its agent failed")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "メインリーダーに渡す" }),
    );
    expect(routeFork).toHaveBeenCalledWith("fork-3");
    // Its row is still there: its transcript says what broke.
    fireEvent.click(
      screen.getByRole("button", { name: /task=9 の依頼の対応/u }),
    );
    expect(openFork).toHaveBeenCalledWith(failed.agentId);
  });

  it("offers nothing more once the orchestrator has it", () => {
    draw([{ ...failed, agentId: undefined, routed: true }]);
    expect(
      screen.queryByRole("button", { name: "メインリーダーに渡す" }),
    ).toBeNull();
    expect(screen.getByText(/handed to the main leader/u)).toBeInTheDocument();
  });
});

describe("a fork's transcript in the pane", () => {
  it("has a header with the way back, which takes the keys; Escape goes back", () => {
    const back = vi.fn();
    render(<ForkPaneHeader fork={working} back={back} />);
    const button = screen.getByRole("button", {
      name: "Back to the main leader",
    });
    expect(button).toHaveFocus();
    expect(
      screen.getByRole("group", { name: "Leader handling a delivery" }),
    ).toHaveTextContent("⑂ esc=12 の対応");
    fireEvent.keyDown(button, { key: "Escape" });
    expect(back).toHaveBeenCalledTimes(1);
    fireEvent.click(button);
    expect(back).toHaveBeenCalledTimes(2);
  });
});

describe("Cancelled", () => {
  it("drops a waiting delivery, or a failed one held, from the keyboard as from the pointer; none on one at work or routed", () => {
    const dropFork = vi.fn();
    render(
      <ForkGroup
        forks={[
          working,
          queued,
          failed,
          { ...failed, key: "fork-9", label: "esc=9 の対応", routed: true },
        ]}
        openFork={vi.fn()}
        routeFork={vi.fn()}
        dropFork={dropFork}
      />,
    );
    const buttons = screen.getAllByRole("button", { name: /^Cancelled: /u });
    expect(buttons.map((one) => one.getAttribute("aria-label"))).toEqual([
      `Cancelled: ${queued.label}`,
      `Cancelled: ${failed.label}`,
    ]);
    buttons[0]!.focus();
    expect(buttons[0]).toHaveFocus();
    fireEvent.click(buttons[0]!);
    expect(dropFork).toHaveBeenCalledWith(queued.key);
  });
});
