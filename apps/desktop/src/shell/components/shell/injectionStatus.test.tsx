// @vitest-environment jsdom

/**
 * What the pane says about a message DevHub queued for its Agent: that it is
 * waiting and for what, and how the last one ended short of failing — a
 * failure is main's toast (`main/shell/agentFailureNotices.ts`). Nothing at
 * all when there is nothing to say.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentSnapshot } from "../../../ipc/appShell";
import { InjectionStatus } from "./InjectionStatus";

afterEach(cleanup);

function mount(
  injection: AgentSnapshot["injection"],
  presentation: AgentSnapshot["presentation"] = "tui",
) {
  return render(
    <InjectionStatus
      agent={{ id: "a-1", injection, presentation } as unknown as AgentSnapshot}
    />,
  );
}

describe("the injection status in an Agent's pane", () => {
  it("draws nothing while nothing is queued and nothing has ended", () => {
    const { container } = mount({
      queued: 0,
      waitingFor: "nothing_queued",
      lastResult: undefined,
    });
    expect(container).toBeEmptyDOMElement();
  });

  it("says a message is waiting, and for what, rather than that it was sent", () => {
    mount({ queued: 1, waitingFor: "agent_busy", lastResult: undefined });
    expect(screen.getByRole("status")).toHaveTextContent(
      "エージェントのターン終了待ち",
    );
  });

  it("distinguishes waiting for the person from waiting for the agent", () => {
    mount({ queued: 2, waitingFor: "awaiting_review", lastResult: undefined });
    expect(screen.getByRole("status")).toHaveTextContent(
      "文面の確認待ち（2 件待機中）",
    );
  });

  it("says a message went, or was cancelled, which an empty queue alone does not", () => {
    mount({
      queued: 0,
      waitingFor: "nothing_queued",
      lastResult: { kind: "sent" },
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "エージェントに送信しました。",
    );
    cleanup();
    mount({
      queued: 0,
      waitingFor: "nothing_queued",
      lastResult: { kind: "cancelled" },
    });
    expect(screen.getByRole("status")).toHaveTextContent(/キャンセルしました/u);
  });

  it("does not say a message went in a GUI Agent's pane, whose transcript already shows it where it went", () => {
    const { container } = mount(
      { queued: 0, waitingFor: "nothing_queued", lastResult: { kind: "sent" } },
      "gui",
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("still says in a GUI Agent's pane what its transcript does not: what waits, and a cancel", () => {
    mount(
      {
        queued: 1,
        waitingFor: "agent_busy",
        lastResult: { kind: "failed", reason: "The Agent ended first." },
      },
      "gui",
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "エージェントのターン終了待ち",
    );
    cleanup();
    mount(
      {
        queued: 0,
        waitingFor: "nothing_queued",
        lastResult: { kind: "cancelled" },
      },
      "gui",
    );
    expect(screen.getByRole("status")).toHaveTextContent(/キャンセルしました/u);
  });

  it("leaves a failed send to its toast, and says only what still waits", () => {
    const { container } = mount({
      queued: 0,
      waitingFor: "nothing_queued",
      lastResult: {
        kind: "failed",
        reason: "The pane closed before the text could be typed.",
      },
    });
    expect(container).toBeEmptyDOMElement();
    cleanup();
    mount({
      queued: 1,
      waitingFor: "agent_busy",
      lastResult: { kind: "failed", reason: "The Agent ended first." },
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/The Agent ended first/)).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "エージェントのターン終了待ち",
    );
  });
});
